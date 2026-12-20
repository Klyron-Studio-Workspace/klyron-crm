"use server"

import { revalidatePath } from "next/cache"

import { logEvent, userActor } from "@/lib/audit"
import { requireTeamUser, type CurrentUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { askAboutChat } from "@/lib/whatsapp/ai"
import { canManageAccount, canUseAccount, COMPANY_ACCOUNT_ID, type WaAccountRef } from "@/lib/whatsapp/access"
import { flushWhatsApp, getSocket, startWhatsApp, stopWhatsApp } from "@/lib/whatsapp/client"
import { applyEdit, applyRevoke, getMessagesPage, ingestMessages, listChats, publishToAccount, requireChat, toChatDTO, toMessageDTO, waAccountsFor } from "@/lib/whatsapp/store"
import { storeVoiceNote } from "@/lib/voice/send"
import { speak, type VoiceId } from "@/lib/voice/tts"
import { WA_EDIT_WINDOW_MS, type WaAccountDTO } from "@/lib/whatsapp/types"

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string }

const NOT_CONNECTED = { ok: false as const, error: "WhatsApp isn't connected. Link it in Settings → WhatsApp." }
const CHAT_NOT_FOUND = { ok: false as const, error: "Chat not found." }

/** The chat if this user may use its account, else null (callers answer "Chat not found."). */
const chatFor = (user: CurrentUser, chatId: string) => requireChat(user, chatId).catch(() => null)

/** Stamps who sent a CRM message, then tells everyone who can see the account. */
async function markSent(accountId: string, chatId: string, waId: string, userId: string) {
  await db.waMessage.updateMany({ where: { chatId, waId }, data: { sentById: userId } })
  const row = await db.waMessage.findFirst({ where: { chatId, waId }, include: { chat: true, sentBy: { select: { name: true } } } })
  if (row) await publishToAccount(accountId, { type: "wa.message", accountId, chat: toChatDTO(row.chat), message: toMessageDTO(row) })
}

/** The WhatsApp accounts this user may use, company first. */
export async function getWhatsAppAccounts(): Promise<WaAccountDTO[]> {
  return waAccountsFor(await requireTeamUser())
}

/** Links (or reconnects) the company account or the user's own personal account. */
export async function linkWhatsApp(kind: "COMPANY" | "PERSONAL"): Promise<Result<{ account: WaAccountDTO }>> {
  const user = await requireTeamUser()
  const ref: WaAccountRef = kind === "COMPANY" ? { id: COMPANY_ACCOUNT_ID, kind, userId: null } : { id: "", kind, userId: user.id }
  if (!canManageAccount(user, ref)) return { ok: false, error: "Only Owners and Admins can link the company WhatsApp." }
  const account =
    kind === "COMPANY"
      ? await db.waAccount.upsert({ where: { id: COMPANY_ACCOUNT_ID }, create: { id: COMPANY_ACCOUNT_ID, kind }, update: {} })
      : await db.waAccount.upsert({ where: { userId: user.id }, create: { kind, userId: user.id }, update: {} })
  await startWhatsApp(account.id)
  await logEvent({ actor: userActor(user), action: "whatsapp.link", metadata: { account: kind === "COMPANY" ? "company" : "personal" } })
  const dto = (await waAccountsFor(user)).find((a) => a.id === account.id)
  return dto ? { ok: true, account: dto } : { ok: false, error: "WhatsApp account not found." }
}

export async function unlinkWhatsApp(accountId: string): Promise<Result> {
  const user = await requireTeamUser()
  const account = await db.waAccount.findUnique({ where: { id: accountId } })
  if (!account || !canUseAccount(user, account)) return { ok: false, error: "WhatsApp account not found." }
  if (!canManageAccount(user, account)) return { ok: false, error: "Only Owners and Admins can unlink the company WhatsApp." }
  await stopWhatsApp(account.id, { logout: true })
  await logEvent({ actor: userActor(user), action: "whatsapp.unlink", metadata: { account: account.kind === "COMPANY" ? "company" : "personal" } })
  return { ok: true }
}

export async function setWhatsAppAi(on: boolean): Promise<Result> {
  const user = await requireTeamUser()
  if (user.role !== "OWNER") return { ok: false, error: "Only the Owner can change this." }
  await db.orgSettings.upsert({ where: { id: "org" }, create: { whatsappAiContext: on }, update: { whatsappAiContext: on } })
  await logEvent({ actor: userActor(user), action: "whatsapp.ai", metadata: { on } })
  revalidatePath("/settings/whatsapp")
  return { ok: true }
}

export async function searchWhatsAppChats(accountId: string, q: string) {
  const user = await requireTeamUser()
  const account = await db.waAccount.findUnique({ where: { id: accountId } })
  if (!account || !canUseAccount(user, account)) return []
  return listChats(account.id, q.slice(0, 100))
}

export async function loadOlderWhatsApp(chatId: string, beforeId: string) {
  const chat = await chatFor(await requireTeamUser(), chatId)
  if (!chat) return { messages: [], hasMore: false }
  return getMessagesPage(chat.id, beforeId)
}

export async function sendWhatsApp(chatId: string, body: string): Promise<Result> {
  const user = await requireTeamUser()
  const text = body.trim()
  if (!text) return { ok: false, error: "Type a message first." }
  if (text.length > 4096) return { ok: false, error: "WhatsApp messages can be up to 4,096 characters." }
  const chat = await chatFor(user, chatId)
  if (!chat) return CHAT_NOT_FOUND
  const sock = getSocket(chat.accountId)
  if (!sock) return NOT_CONNECTED
  try {
    const sent = await sock.sendMessage(chat.jid, { text })
    // Usually stored already via the socket's own event; this covers the gap (duplicates are skipped).
    await flushWhatsApp(chat.accountId)
    if (sent?.key.id) {
      await ingestMessages(chat.accountId, [sent], { live: false, countUnread: false })
      await markSent(chat.accountId, chat.id, sent.key.id, user.id)
    }
    return { ok: true }
  } catch (error) {
    console.error("[whatsapp] send failed:", error)
    return { ok: false, error: "WhatsApp didn't accept the message. Try again." }
  }
}

/** Speaks `text` with the local voice model and sends it as a WhatsApp voice note. */
export async function sendWhatsAppVoice(chatId: string, text: string, voice?: VoiceId): Promise<Result<{ seconds: number }>> {
  const user = await requireTeamUser()
  const chat = await chatFor(user, chatId)
  if (!chat) return CHAT_NOT_FOUND
  const sock = getSocket(chat.accountId)
  if (!sock) return NOT_CONNECTED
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
    const sent = await sock.sendMessage(chat.jid, content)
    await flushWhatsApp(chat.accountId)
    if (sent?.key.id) {
      await ingestMessages(chat.accountId, [sent], { live: false, countUnread: false })
      // Keep our copy, so it plays right away without downloading it back from WhatsApp.
      const file = await storeVoiceNote(note, { uploadedById: user.id, waAccountId: chat.accountId })
      await db.waMessage.updateMany({ where: { chatId: chat.id, waId: sent.key.id, fileId: null }, data: { fileId: file.id } })
      await markSent(chat.accountId, chat.id, sent.key.id, user.id)
    }
    return { ok: true, seconds: Math.round(note.durationMs / 1000) }
  } catch (error) {
    console.error("[whatsapp] voice send failed:", error)
    return { ok: false, error: "WhatsApp didn't accept the voice message. Try again." }
  }
}

/**
 * A message sent from this account's number that the user may change. requireChat is the whole rule:
 * on the company account anyone who can use it may (like whoever holds the phone); a personal
 * account is only usable by its owner.
 */
async function ownMessage(user: CurrentUser, messageId: string) {
  const m = await db.waMessage.findUnique({ where: { id: messageId }, omit: { raw: true } })
  if (!m || !m.fromMe || m.deletedAt) return null
  const chat = await chatFor(user, m.chatId)
  return chat ? { ...m, chat } : null
}

export async function editWhatsApp(messageId: string, body: string): Promise<Result> {
  const user = await requireTeamUser()
  const text = body.trim()
  if (!text) return { ok: false, error: "A message can't be empty. Delete it instead." }
  const m = await ownMessage(user, messageId)
  if (!m) return { ok: false, error: "You can only edit your own messages." }
  if (Date.now() - m.sentAt.getTime() > WA_EDIT_WINDOW_MS) return { ok: false, error: "WhatsApp only allows edits within 15 minutes of sending." }
  const sock = getSocket(m.chat.accountId)
  if (!sock) return NOT_CONNECTED
  try {
    await sock.sendMessage(m.chat.jid, { text, edit: { remoteJid: m.chat.jid, id: m.waId, fromMe: true } })
    await applyEdit(m.chat.accountId, m.chat.jid, m.waId, text, true)
    return { ok: true }
  } catch (error) {
    console.error("[whatsapp] edit failed:", error)
    return { ok: false, error: "WhatsApp didn't accept the edit. Try again." }
  }
}

/** Deletes a message sent from this number, for everyone. */
export async function deleteWhatsApp(messageId: string): Promise<Result> {
  const user = await requireTeamUser()
  const m = await ownMessage(user, messageId)
  if (!m) return { ok: false, error: "You can only delete your own messages." }
  const sock = getSocket(m.chat.accountId)
  if (!sock) return NOT_CONNECTED
  try {
    await sock.sendMessage(m.chat.jid, { delete: { remoteJid: m.chat.jid, id: m.waId, fromMe: true } })
    await applyRevoke(m.chat.accountId, m.chat.jid, m.waId, true)
    return { ok: true }
  } catch (error) {
    console.error("[whatsapp] delete failed:", error)
    return { ok: false, error: "WhatsApp didn't delete the message. Try again." }
  }
}

/** Clears the unread count and sends read receipts for the latest incoming messages. */
export async function markWhatsAppRead(chatId: string) {
  const chat = await chatFor(await requireTeamUser(), chatId)
  if (!chat?.unread) return
  await db.waChat.update({ where: { id: chat.id }, data: { unread: 0 } })
  const sock = getSocket(chat.accountId)
  if (!sock) return
  const latest = await db.waMessage.findMany({
    where: { chatId: chat.id, fromMe: false },
    orderBy: { sentAt: "desc" },
    take: Math.min(chat.unread, 50),
    select: { waId: true, senderJid: true },
  })
  await sock.readMessages(latest.map((m) => ({ remoteJid: chat.jid, id: m.waId, fromMe: false, participant: m.senderJid ?? undefined }))).catch(() => {})
}

export async function askAiAboutWhatsApp(chatId: string, mode: "summary" | "reply") {
  const user = await requireTeamUser()
  const chat = await chatFor(user, chatId)
  if (!chat) return CHAT_NOT_FOUND
  return askAboutChat(user.id, chat.id, mode)
}
