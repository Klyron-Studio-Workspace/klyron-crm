import "server-only"

import {
  BufferJSON,
  getContentType,
  isJidGroup,
  isLidUser,
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
  type Chat,
  type ChatUpdate,
  type Contact,
  type WAMessage,
  type WAMessageKey,
} from "baileys"

import { db } from "@/lib/db"
import type { Prisma, WaChat, WaMessage } from "@/lib/generated/prisma/client"
import { publish } from "@/lib/realtime/bus"
import type { RealtimeEvent } from "@/lib/realtime/events"
import type { WaChatDTO, WaMessageDTO } from "@/lib/whatsapp/types"

const PAGE_SIZE = 50
const INSERT_CHUNK = 500

// ─── Owners (the only people who see WhatsApp) ──────────────────────────────

let ownerCache: { ids: string[]; at: number } | null = null
async function ownerIds() {
  if (!ownerCache || Date.now() - ownerCache.at > 60_000) {
    const owners = await db.user.findMany({ where: { role: "OWNER", status: "ACTIVE" }, select: { id: true } })
    ownerCache = { ids: owners.map((o) => o.id), at: Date.now() }
  }
  return ownerCache.ids
}

export async function publishToOwners(event: RealtimeEvent) {
  publish(await ownerIds(), event)
}

// ─── Parsing ────────────────────────────────────────────────────────────────

/** The chat a message belongs to. Prefers the phone-number id over WhatsApp's hidden "lid" id. Null = skip (status, channels). */
export function chatJidOf(key: WAMessageKey): string | null {
  const jid = key.remoteJid
  if (!jid || jid.endsWith("@broadcast") || jid.endsWith("@newsletter")) return null
  const alt = key.remoteJidAlt
  return jidNormalizedUser(isLidUser(jid) && alt?.endsWith("@s.whatsapp.net") ? alt : jid)
}

export const phoneOf = (jid: string) => (jid.endsWith("@s.whatsapp.net") ? jid.split("@")[0] : null)

const SKIP = new Set([
  "reactionMessage",
  "senderKeyDistributionMessage",
  "messageContextInfo",
  "pollUpdateMessage",
  "keepInChatMessage",
  "encReactionMessage",
  "pinInChatMessage",
])

const LABELS: Record<string, string> = {
  imageMessage: "Photo",
  videoMessage: "Video",
  ptvMessage: "Video note",
  audioMessage: "Audio",
  documentMessage: "Document",
  stickerMessage: "Sticker",
  lottieStickerMessage: "Animated sticker",
  locationMessage: "Location",
  liveLocationMessage: "Live location",
  contactMessage: "Contact",
  contactsArrayMessage: "Contacts",
  pollCreationMessage: "Poll",
  pollCreationMessageV3: "Poll",
}
const MEDIA = new Set(["imageMessage", "videoMessage", "ptvMessage", "audioMessage", "documentMessage", "stickerMessage"])

export const labelFor = (type: string) => LABELS[type] ?? type.replace(/Message$/, "")

function textOf(message: proto.IMessage | null | undefined) {
  const c = normalizeMessageContent(message)
  return (
    c?.conversation ??
    c?.extendedTextMessage?.text ??
    c?.imageMessage?.caption ??
    c?.videoMessage?.caption ??
    c?.documentMessage?.caption ??
    null
  )
}

type Parsed =
  | { kind: "message"; type: string; body: string | null; mediaMime: string | null; mediaName: string | null }
  | { kind: "edit"; id: string; text: string | null }
  | { kind: "revoke"; id: string }

function parse(message: proto.IMessage | null | undefined): Parsed | null {
  const content = normalizeMessageContent(message)
  const type = content && getContentType(content)
  if (!content || !type || SKIP.has(type)) return null

  const protocol = type === "protocolMessage" ? content.protocolMessage : type === "editedMessage" ? content.editedMessage?.message?.protocolMessage : null
  if (type === "protocolMessage" || type === "editedMessage") {
    const id = protocol?.key?.id
    if (!id) return null
    if (protocol.type === proto.Message.ProtocolMessage.Type.REVOKE) return { kind: "revoke", id }
    if (protocol.type === proto.Message.ProtocolMessage.Type.MESSAGE_EDIT) return { kind: "edit", id, text: textOf(protocol.editedMessage) }
    return null
  }

  const node = content[type] as { mimetype?: string | null; fileName?: string | null; name?: string | null } | undefined
  const isMedia = MEDIA.has(type)
  let body = textOf(content)
  if (!body && (type === "pollCreationMessage" || type === "pollCreationMessageV3")) body = node?.name ? `Poll: ${node.name}` : null
  if (!body && !isMedia) body = `[${labelFor(type)}]`
  return {
    kind: "message",
    type,
    body,
    mediaMime: isMedia ? (node?.mimetype ?? "application/octet-stream").split(";")[0] : null,
    mediaName: isMedia ? (node?.fileName ?? null) : null,
  }
}

const preview = (row: { body: string | null; type: string }) => (row.body ?? `[${labelFor(row.type)}]`).replace(/\s+/g, " ").slice(0, 255)

const sentAtOf = (m: WAMessage) => new Date(Number(m.messageTimestamp ?? 0) * 1000 || Date.now())

// ─── DTOs ───────────────────────────────────────────────────────────────────

export function toChatDTO(chat: WaChat): WaChatDTO {
  return {
    jid: chat.jid,
    name: chat.name ?? (chat.phone ? `+${chat.phone}` : chat.isGroup ? "Group" : "Unknown"),
    phone: chat.phone,
    isGroup: chat.isGroup,
    unread: chat.unread,
    lastMessageAt: chat.lastMessageAt?.toISOString() ?? null,
    lastPreview: chat.lastPreview,
  }
}

export function toMessageDTO(m: WaMessage): WaMessageDTO {
  const deleted = Boolean(m.deletedAt)
  return {
    id: m.id,
    chatJid: m.chatJid,
    fromMe: m.fromMe,
    senderName: m.senderName,
    body: deleted ? null : m.body,
    type: m.type,
    media: !deleted && m.mediaMime ? { mime: m.mediaMime, name: m.mediaName } : null,
    sentAt: m.sentAt.toISOString(),
    editedAt: m.editedAt?.toISOString() ?? null,
    deleted,
  }
}

// ─── Writes (called from the socket, one batch at a time) ───────────────────

/**
 * Stores messages. History batches can hold thousands, so rows go in with chunked
 * multi-row inserts (duplicates skipped) and each chat is touched once per batch.
 * `live` publishes each new message to the Owners' open tabs.
 */
export async function ingestMessages(messages: WAMessage[], options: { live: boolean; countUnread: boolean }) {
  const rows: Prisma.WaMessageCreateManyInput[] = []
  for (const m of messages) {
    const chatJid = m.key && chatJidOf(m.key)
    if (!chatJid || !m.key.id) continue
    const parsed = parse(m.message)
    if (!parsed) continue
    if (parsed.kind === "edit") {
      await applyEdit(chatJid, parsed.id, parsed.text, options.live)
      continue
    }
    if (parsed.kind === "revoke") {
      await applyRevoke(chatJid, parsed.id, options.live)
      continue
    }
    const group = Boolean(isJidGroup(chatJid))
    rows.push({
      chatJid,
      waId: m.key.id,
      fromMe: Boolean(m.key.fromMe),
      senderJid: group ? (m.key.participantAlt ?? m.key.participant ?? null) : null,
      senderName: m.key.fromMe ? null : (m.pushName ?? null),
      body: parsed.body,
      type: parsed.type,
      mediaMime: parsed.mediaMime,
      mediaName: parsed.mediaName,
      raw: parsed.mediaMime ? JSON.stringify(m, BufferJSON.replacer) : null,
      sentAt: sentAtOf(m),
    })
  }
  if (rows.length === 0) return

  // Chats first (messages reference them), then one update per chat with its newest message.
  const newest = new Map<string, Prisma.WaMessageCreateManyInput>()
  const incoming = new Map<string, number>()
  for (const row of rows) {
    const current = newest.get(row.chatJid)
    if (!current || new Date(row.sentAt) >= new Date(current.sentAt)) newest.set(row.chatJid, row)
    if (options.countUnread && !row.fromMe) incoming.set(row.chatJid, (incoming.get(row.chatJid) ?? 0) + 1)
  }
  await db.waChat.createMany({
    data: [...newest.keys()].map((jid) => ({ jid, phone: phoneOf(jid), isGroup: Boolean(isJidGroup(jid)) })),
    skipDuplicates: true,
  })
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    await db.waMessage.createMany({ data: rows.slice(i, i + INSERT_CHUNK), skipDuplicates: true })
  }
  for (const [jid, row] of newest) {
    await db.waChat.updateMany({
      where: { jid, OR: [{ lastMessageAt: null }, { lastMessageAt: { lte: row.sentAt } }] },
      data: { lastMessageAt: row.sentAt, lastPreview: preview({ body: row.body ?? null, type: row.type }) },
    })
    const count = incoming.get(jid)
    if (count) await db.waChat.update({ where: { jid }, data: { unread: { increment: count } } })
    // 1:1 chats with no saved contact name: use the sender's WhatsApp name.
    if (!row.fromMe && row.senderName && !isJidGroup(jid)) {
      await db.waChat.updateMany({ where: { jid, name: null }, data: { name: row.senderName.slice(0, 255) } })
    }
  }

  if (!options.live) return
  const stored = await db.waMessage.findMany({
    where: { OR: rows.map((r) => ({ chatJid: r.chatJid, waId: r.waId })) },
    include: { chat: true },
  })
  for (const m of stored) await publishToOwners({ type: "wa.message", chat: toChatDTO(m.chat), message: toMessageDTO(m) })
}

export async function applyEdit(chatJid: string, waId: string, text: string | null, live: boolean) {
  if (text === null) return
  const updated = await db.waMessage.updateMany({ where: { chatJid, waId }, data: { body: text, editedAt: new Date() } })
  if (live && updated.count) await publishUpdate(chatJid, waId)
}

export async function applyRevoke(chatJid: string, waId: string, live: boolean) {
  const updated = await db.waMessage.updateMany({ where: { chatJid, waId, deletedAt: null }, data: { deletedAt: new Date(), body: null, raw: null } })
  if (live && updated.count) await publishUpdate(chatJid, waId)
}

async function publishUpdate(chatJid: string, waId: string) {
  const m = await db.waMessage.findUnique({ where: { chatJid_waId: { chatJid, waId } } })
  if (m) await publishToOwners({ type: "wa.message.update", message: toMessageDTO(m) })
}

/** Contact names. Only chats already stored are touched, so a big address book stays cheap. */
export async function applyContacts(contacts: Partial<Contact>[]) {
  const known = new Set((await db.waChat.findMany({ where: { isGroup: false }, select: { jid: true } })).map((c) => c.jid))
  for (const c of contacts) {
    const jids = [c.id, c.phoneNumber].filter((j): j is string => Boolean(j)).map(jidNormalizedUser).filter((j) => known.has(j))
    if (jids.length === 0) continue
    const fallback = c.notify ?? c.verifiedName
    if (c.name) await db.waChat.updateMany({ where: { jid: { in: jids } }, data: { name: c.name.slice(0, 255) } })
    else if (fallback) await db.waChat.updateMany({ where: { jid: { in: jids }, name: null }, data: { name: fallback.slice(0, 255) } })
  }
}

/** Chat names (groups) and unread counts from WhatsApp. */
export async function applyChats(chats: (Chat | ChatUpdate)[]) {
  const usable = chats.filter((c): c is Chat & { id: string } => Boolean(c.id) && !c.id!.endsWith("@broadcast") && !c.id!.endsWith("@newsletter"))
  if (usable.length === 0) return
  await db.waChat.createMany({
    data: usable.map((c) => {
      const jid = jidNormalizedUser(c.id)
      return { jid, phone: phoneOf(jid), isGroup: Boolean(isJidGroup(jid)) }
    }),
    skipDuplicates: true,
  })
  for (const c of usable) {
    const data: Prisma.WaChatUpdateInput = {}
    if (c.name) data.name = c.name.slice(0, 255)
    if (typeof c.unreadCount === "number") data.unread = Math.max(0, c.unreadCount)
    if (Object.keys(data).length) await db.waChat.update({ where: { jid: jidNormalizedUser(c.id) }, data })
  }
}

// ─── Reads ──────────────────────────────────────────────────────────────────

/** Most recent chats first, optionally filtered by name or number. */
export async function listChats(q = "", take = 100) {
  const term = q.trim()
  const digits = term.replace(/\D/g, "")
  const chats = await db.waChat.findMany({
    where: term
      ? { OR: [{ name: { contains: term } }, ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : [])] }
      : { lastMessageAt: { not: null } },
    orderBy: { lastMessageAt: "desc" },
    take,
  })
  return chats.map(toChatDTO)
}

/** One page of messages, oldest first. `beforeId` pages backwards (keyset on sentAt, id). */
export async function getMessagesPage(chatJid: string, beforeId?: string) {
  const rows = await db.waMessage.findMany({
    where: { chatJid },
    orderBy: [{ sentAt: "desc" }, { id: "desc" }],
    take: PAGE_SIZE + 1,
    ...(beforeId ? { cursor: { id: beforeId }, skip: 1 } : {}),
    omit: { raw: true },
  })
  const hasMore = rows.length > PAGE_SIZE
  return { messages: rows.slice(0, PAGE_SIZE).reverse().map((m) => toMessageDTO({ ...m, raw: null })), hasMore }
}

/** Plain-text transcript of a chat's latest messages, for the AI. Oldest first. */
export async function chatTranscript(chatJid: string, take = 60) {
  const chat = await db.waChat.findUnique({ where: { jid: chatJid } })
  if (!chat) return null
  const rows = await db.waMessage.findMany({
    where: { chatJid, deletedAt: null },
    orderBy: { sentAt: "desc" },
    take,
    select: { fromMe: true, senderName: true, body: true, type: true, sentAt: true },
  })
  const name = toChatDTO(chat).name
  const lines = rows.reverse().map((m) => `[${m.sentAt.toISOString().slice(0, 16).replace("T", " ")}] ${m.fromMe ? "Us" : (m.senderName ?? name)}: ${preview(m)}`)
  return { name, transcript: lines.join("\n") }
}

/** Finds the 1:1 chat for a phone number (matches on the last 9 digits, so local and international formats meet). */
export async function findChatByPhone(phone: string | null | undefined) {
  const digits = phone?.replace(/\D/g, "") ?? ""
  if (digits.length < 7) return null
  return db.waChat.findFirst({ where: { isGroup: false, phone: { endsWith: digits.slice(-9) } }, orderBy: { lastMessageAt: "desc" } })
}
