"use server"

import { revalidatePath } from "next/cache"

import { logEvent, userActor } from "@/lib/audit"
import { requireTeamUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { askAboutChat } from "@/lib/whatsapp/ai"
import { flushWhatsApp, getSocket, getWaState, startWhatsApp, stopWhatsApp } from "@/lib/whatsapp/client"
import { applyEdit, applyRevoke, getMessagesPage, ingestMessages, listChats, publishToOwners, toChatDTO, toMessageDTO } from "@/lib/whatsapp/store"
import { storeVoiceNote } from "@/lib/voice/send"
import { speak, type VoiceId } from "@/lib/voice/tts"
import { WA_EDIT_WINDOW_MS } from "@/lib/whatsapp/types"

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string }

/** WhatsApp is the Owner's linked account: nobody else can see or use it. */
async function requireOwner() {
  const user = await requireTeamUser()
  if (user.role !== "OWNER") throw new Error("Only the Owner can use WhatsApp.")
  return user
}

const NOT_CONNECTED = { ok: false as const, error: "WhatsApp isn't connected. Link it in Settings → WhatsApp." }

export async function getWhatsAppState() {
  await requireOwner()
  return getWaState()
}

export async function linkWhatsApp() {
  const user = await requireOwner()
  await startWhatsApp()
  await logEvent({ actor: userActor(user), action: "whatsapp.link" })
  return getWaState()
}

export async function unlinkWhatsApp(): Promise<Result> {
  const user = await requireOwner()
  await stopWhatsApp({ logout: true })
  await logEvent({ actor: userActor(user), action: "whatsapp.unlink" })
  return { ok: true }
}

export async function setWhatsAppAi(on: boolean): Promise<Result> {
  const user = await requireOwner()
  await db.orgSettings.upsert({ where: { id: "org" }, create: { whatsappAiContext: on }, update: { whatsappAiContext: on } })
  await logEvent({ actor: userActor(user), action: "whatsapp.ai", metadata: { on } })
  revalidatePath("/settings/whatsapp")
  return { ok: true }
}

export async function searchWhatsAppChats(q: string) {
  await requireOwner()
  return listChats(q.slice(0, 100))
}

export async function loadOlderWhatsApp(chatJid: string, beforeId: string) {
  await requireOwner()
  return getMessagesPage(chatJid, beforeId)
}

export async function sendWhatsApp(chatJid: string, body: string): Promise<Result> {
  await requireOwner()
  const text = body.trim()
  if (!text) return { ok: false, error: "Type a message first." }
  if (text.length > 4096) return { ok: false, error: "WhatsApp messages can be up to 4,096 characters." }
  const sock = getSocket()
  if (!sock) return NOT_CONNECTED
  if (!(await db.waChat.findUnique({ where: { jid: chatJid }, select: { jid: true } }))) return { ok: false, error: "Chat not found." }
  try {
    const sent = await sock.sendMessage(chatJid, { text })
    // Usually stored already via the socket's own event; this covers the gap (duplicates are skipped).
    await flushWhatsApp()
    if (sent) await ingestMessages([sent], { live: true, countUnread: false })
    return { ok: true }
  } catch (error) {
    console.error("[whatsapp] send failed:", error)
    return { ok: false, error: "WhatsApp didn't accept the message. Try again." }
  }
}

/** Speaks `text` with the local voice model and sends it as a WhatsApp voice note. */
export async function sendWhatsAppVoice(chatJid: string, text: string, voice?: VoiceId): Promise<Result<{ seconds: number }>> {
  const user = await requireOwner()
  const sock = getSocket()
  if (!sock) return NOT_CONNECTED
  if (!(await db.waChat.findUnique({ where: { jid: chatJid }, select: { jid: true } }))) return { ok: false, error: "Chat not found." }
  let note
  try {
    note = await speak(text, voice)
  } catch (error) {
    console.error("[voice] speech failed:", error)
    return { ok: false, error: error instanceof Error ? error.message : "Couldn't make the voice message." }
  }
  try {
    const content = {
      audio: note.audio,
      mimetype: "audio/ogg; codecs=opus",
      ptt: true,
      seconds: Math.max(1, Math.round(note.durationMs / 1000)),
      // WhatsApp draws voice notes from 64 bars, 0–100.
      waveform: new Uint8Array(note.waveform),
    }
    const sent = await sock.sendMessage(chatJid, content)
    await flushWhatsApp()
    if (sent?.key.id) {
      await ingestMessages([sent], { live: false, countUnread: false })
      // Keep our copy, so it plays right away without downloading it back from WhatsApp.
      const file = await storeVoiceNote(note, { uploadedById: user.id, whatsapp: true })
      await db.waMessage.updateMany({ where: { waId: sent.key.id, fileId: null }, data: { fileId: file.id } })
      const row = await db.waMessage.findFirst({ where: { waId: sent.key.id }, include: { chat: true } })
      if (row) await publishToOwners({ type: "wa.message", chat: toChatDTO(row.chat), message: toMessageDTO(row) })
    }
    return { ok: true, seconds: Math.round(note.durationMs / 1000) }
  } catch (error) {
    console.error("[whatsapp] voice send failed:", error)
    return { ok: false, error: "WhatsApp didn't accept the voice message. Try again." }
  }
}

async function ownMessage(messageId: string) {
  const m = await db.waMessage.findUnique({ where: { id: messageId }, omit: { raw: true } })
  return m && m.fromMe && !m.deletedAt ? m : null
}

export async function editWhatsApp(messageId: string, body: string): Promise<Result> {
  await requireOwner()
  const text = body.trim()
  if (!text) return { ok: false, error: "A message can't be empty. Delete it instead." }
  const m = await ownMessage(messageId)
  if (!m) return { ok: false, error: "You can only edit your own messages." }
  if (Date.now() - m.sentAt.getTime() > WA_EDIT_WINDOW_MS) return { ok: false, error: "WhatsApp only allows edits within 15 minutes of sending." }
  const sock = getSocket()
  if (!sock) return NOT_CONNECTED
  try {
    await sock.sendMessage(m.chatJid, { text, edit: { remoteJid: m.chatJid, id: m.waId, fromMe: true } })
    await applyEdit(m.chatJid, m.waId, text, true)
    return { ok: true }
  } catch (error) {
    console.error("[whatsapp] edit failed:", error)
    return { ok: false, error: "WhatsApp didn't accept the edit. Try again." }
  }
}

/** Deletes your own message for everyone. */
export async function deleteWhatsApp(messageId: string): Promise<Result> {
  await requireOwner()
  const m = await ownMessage(messageId)
  if (!m) return { ok: false, error: "You can only delete your own messages." }
  const sock = getSocket()
  if (!sock) return NOT_CONNECTED
  try {
    await sock.sendMessage(m.chatJid, { delete: { remoteJid: m.chatJid, id: m.waId, fromMe: true } })
    await applyRevoke(m.chatJid, m.waId, true)
    return { ok: true }
  } catch (error) {
    console.error("[whatsapp] delete failed:", error)
    return { ok: false, error: "WhatsApp didn't delete the message. Try again." }
  }
}

/** Clears the unread count and sends read receipts for the latest incoming messages. */
export async function markWhatsAppRead(chatJid: string) {
  await requireOwner()
  const chat = await db.waChat.findUnique({ where: { jid: chatJid }, select: { unread: true } })
  if (!chat?.unread) return
  await db.waChat.update({ where: { jid: chatJid }, data: { unread: 0 } })
  const sock = getSocket()
  if (!sock) return
  const latest = await db.waMessage.findMany({
    where: { chatJid, fromMe: false },
    orderBy: { sentAt: "desc" },
    take: Math.min(chat.unread, 50),
    select: { waId: true, senderJid: true },
  })
  await sock.readMessages(latest.map((m) => ({ remoteJid: chatJid, id: m.waId, fromMe: false, participant: m.senderJid ?? undefined }))).catch(() => {})
}

export async function askAiAboutWhatsApp(chatJid: string, mode: "summary" | "reply") {
  const user = await requireOwner()
  return askAboutChat(user.id, chatJid, mode)
}
