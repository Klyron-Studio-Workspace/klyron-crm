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
import type { Prisma, WaAccount, WaChat, WaMessage } from "@/lib/generated/prisma/client"
import { publish } from "@/lib/realtime/bus"
import type { RealtimeEvent } from "@/lib/realtime/events"
import { accountLabel, canManageAccount, canUseAccount, type WaPerson } from "@/lib/whatsapp/access"
import type { WaAccountDTO, WaChatDTO, WaMessageDTO, WaStateDTO } from "@/lib/whatsapp/types"

const PAGE_SIZE = 50
const INSERT_CHUNK = 500

// ─── Who sees an account ────────────────────────────────────────────────────

let teamCache: { ids: string[]; at: number } | null = null
async function teamIds() {
  if (!teamCache || Date.now() - teamCache.at > 60_000) {
    const team = await db.user.findMany({ where: { role: { not: "CLIENT" }, status: "ACTIVE" }, select: { id: true } })
    teamCache = { ids: team.map((u) => u.id), at: Date.now() }
  }
  return teamCache.ids
}

/** Sends to the personal account's owner only, or to the whole active team for the company account. */
export async function publishToAccount(accountId: string, event: RealtimeEvent) {
  const account = await db.waAccount.findUnique({ where: { id: accountId }, select: { kind: true, userId: true } })
  if (!account) return
  publish(account.kind === "COMPANY" ? await teamIds() : account.userId ? [account.userId] : [], event)
}

/** The accounts this user may use, company first. */
const OFF: WaStateDTO = { status: "off", qr: null, me: null, error: null }
/** Live state from the connection map client.ts keeps on globalThis (read here so store.ts doesn't import client.ts). */
const stateOf = (accountId: string) =>
  (globalThis as unknown as { whatsappAccounts?: Map<string, { state: WaStateDTO }> }).whatsappAccounts?.get(accountId)?.state ?? OFF

export async function waAccountsFor(user: WaPerson): Promise<WaAccountDTO[]> {
  const accounts = await db.waAccount.findMany({
    where: { OR: [{ kind: "COMPANY" }, { userId: user.id }] },
    include: { user: { select: { name: true } } },
    orderBy: { kind: "asc" },
  })
  return accounts
    .filter((a) => canUseAccount(user, a))
    .map((a) => ({ id: a.id, kind: a.kind, label: accountLabel({ ...a, ownerName: a.user?.name }), phone: a.phone, state: stateOf(a.id), canManage: canManageAccount(user, a) }))
}

/**
 * The refusal message when this phone is live on another account, else null. Only accounts that are
 * linked right now count (`isLinked`): an unlinked account keeps its old phone, but must not block it.
 */
export async function phoneTakenMessage(accountId: string, phone: string, isLinked: (accountId: string) => boolean) {
  const digits = (p: string | null) => p?.replace(/\D/g, "") ?? ""
  const others = await db.waAccount.findMany({ where: { id: { not: accountId }, phone: { not: null } }, include: { user: { select: { name: true } } } })
  const taken = others.find((a) => digits(a.phone) === digits(phone) && isLinked(a.id))
  return taken ? `This number is already linked as ${accountLabel({ ...taken, ownerName: taken.user?.name })}.` : null
}

/** A chat the user may open, with its account. Anything else is "Chat not found.", so ids reveal nothing. */
export async function requireChat(user: WaPerson, chatId: string): Promise<WaChat & { account: WaAccount }> {
  const chat = await db.waChat.findUnique({ where: { id: chatId }, include: { account: true } })
  if (!chat || !canUseAccount(user, chat.account)) throw new Error("Chat not found.")
  return chat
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
    id: chat.id,
    accountId: chat.accountId,
    jid: chat.jid,
    name: chat.name ?? (chat.phone ? `+${chat.phone}` : chat.isGroup ? "Group" : "Unknown"),
    phone: chat.phone,
    isGroup: chat.isGroup,
    unread: chat.unread,
    lastMessageAt: chat.lastMessageAt?.toISOString() ?? null,
    lastPreview: chat.lastPreview,
  }
}

export function toMessageDTO(m: WaMessage & { sentBy?: { name: string } | null }): WaMessageDTO {
  const deleted = Boolean(m.deletedAt)
  return {
    id: m.id,
    chatId: m.chatId,
    fromMe: m.fromMe,
    sentBy: m.sentBy?.name ?? null,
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

const withSender = { sentBy: { select: { name: true } } } as const

/**
 * Stores an account's messages. History batches can hold thousands, so rows go in with chunked
 * multi-row inserts (duplicates skipped) and each chat is touched once per batch.
 * `live` publishes each new message to the people who can see the account.
 */
export async function ingestMessages(accountId: string, messages: WAMessage[], options: { live: boolean; countUnread: boolean }) {
  const rows: (Omit<Prisma.WaMessageCreateManyInput, "chatId"> & { jid: string })[] = []
  for (const m of messages) {
    const chatJid = m.key && chatJidOf(m.key)
    if (!chatJid || !m.key.id) continue
    const parsed = parse(m.message)
    if (!parsed) continue
    if (parsed.kind === "edit") {
      await applyEdit(accountId, chatJid, parsed.id, parsed.text, options.live)
      continue
    }
    if (parsed.kind === "revoke") {
      await applyRevoke(accountId, chatJid, parsed.id, options.live)
      continue
    }
    const group = Boolean(isJidGroup(chatJid))
    rows.push({
      jid: chatJid,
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
  const newest = new Map<string, (typeof rows)[number]>()
  const incoming = new Map<string, number>()
  for (const row of rows) {
    const current = newest.get(row.jid)
    if (!current || new Date(row.sentAt) >= new Date(current.sentAt)) newest.set(row.jid, row)
    if (options.countUnread && !row.fromMe) incoming.set(row.jid, (incoming.get(row.jid) ?? 0) + 1)
  }
  await db.waChat.createMany({
    data: [...newest.keys()].map((jid) => ({ accountId, jid, phone: phoneOf(jid), isGroup: Boolean(isJidGroup(jid)) })),
    skipDuplicates: true,
  })
  const chatIds = new Map(
    (await db.waChat.findMany({ where: { accountId, jid: { in: [...newest.keys()] } }, select: { id: true, jid: true } })).map((c) => [c.jid, c.id]),
  )
  const data = rows.map(({ jid, ...row }) => ({ ...row, chatId: chatIds.get(jid)! }))
  for (let i = 0; i < data.length; i += INSERT_CHUNK) {
    await db.waMessage.createMany({ data: data.slice(i, i + INSERT_CHUNK), skipDuplicates: true })
  }
  for (const [jid, row] of newest) {
    const id = chatIds.get(jid)!
    await db.waChat.updateMany({
      where: { id, OR: [{ lastMessageAt: null }, { lastMessageAt: { lte: row.sentAt } }] },
      data: { lastMessageAt: row.sentAt, lastPreview: preview({ body: row.body ?? null, type: row.type }) },
    })
    const count = incoming.get(jid)
    if (count) await db.waChat.update({ where: { id }, data: { unread: { increment: count } } })
    // 1:1 chats with no saved contact name: use the sender's WhatsApp name.
    if (!row.fromMe && row.senderName && !isJidGroup(jid)) {
      await db.waChat.updateMany({ where: { id, name: null }, data: { name: row.senderName.slice(0, 255) } })
    }
  }

  if (!options.live) return
  const stored = await db.waMessage.findMany({
    where: { OR: data.map((r) => ({ chatId: r.chatId, waId: r.waId })) },
    include: { chat: true, ...withSender },
  })
  for (const m of stored) await publishToAccount(accountId, { type: "wa.message", accountId, chat: toChatDTO(m.chat), message: toMessageDTO(m) })
}

export async function applyEdit(accountId: string, jid: string, waId: string, text: string | null, live: boolean) {
  if (text === null) return
  const updated = await db.waMessage.updateMany({ where: { chat: { accountId, jid }, waId }, data: { body: text, editedAt: new Date() } })
  if (live && updated.count) await publishUpdate(accountId, jid, waId)
}

export async function applyRevoke(accountId: string, jid: string, waId: string, live: boolean) {
  const updated = await db.waMessage.updateMany({ where: { chat: { accountId, jid }, waId, deletedAt: null }, data: { deletedAt: new Date(), body: null, raw: null } })
  if (live && updated.count) await publishUpdate(accountId, jid, waId)
}

async function publishUpdate(accountId: string, jid: string, waId: string) {
  const m = await db.waMessage.findFirst({ where: { chat: { accountId, jid }, waId }, include: withSender })
  if (m) await publishToAccount(accountId, { type: "wa.message.update", accountId, message: toMessageDTO(m) })
}

/** Contact names. Only chats already stored are touched, so a big address book stays cheap. */
export async function applyContacts(accountId: string, contacts: Partial<Contact>[]) {
  const known = new Set((await db.waChat.findMany({ where: { accountId, isGroup: false }, select: { jid: true } })).map((c) => c.jid))
  for (const c of contacts) {
    const jids = [c.id, c.phoneNumber].filter((j): j is string => Boolean(j)).map(jidNormalizedUser).filter((j) => known.has(j))
    if (jids.length === 0) continue
    const fallback = c.notify ?? c.verifiedName
    if (c.name) await db.waChat.updateMany({ where: { accountId, jid: { in: jids } }, data: { name: c.name.slice(0, 255) } })
    else if (fallback) await db.waChat.updateMany({ where: { accountId, jid: { in: jids }, name: null }, data: { name: fallback.slice(0, 255) } })
  }
}

/** Chat names (groups) and unread counts from WhatsApp. */
export async function applyChats(accountId: string, chats: (Chat | ChatUpdate)[]) {
  const usable = chats.filter((c): c is Chat & { id: string } => Boolean(c.id) && !c.id!.endsWith("@broadcast") && !c.id!.endsWith("@newsletter"))
  if (usable.length === 0) return
  await db.waChat.createMany({
    data: usable.map((c) => {
      const jid = jidNormalizedUser(c.id)
      return { accountId, jid, phone: phoneOf(jid), isGroup: Boolean(isJidGroup(jid)) }
    }),
    skipDuplicates: true,
  })
  for (const c of usable) {
    const data: Prisma.WaChatUpdateInput = {}
    if (c.name) data.name = c.name.slice(0, 255)
    if (typeof c.unreadCount === "number") data.unread = Math.max(0, c.unreadCount)
    if (Object.keys(data).length) await db.waChat.update({ where: { accountId_jid: { accountId, jid: jidNormalizedUser(c.id) } }, data })
  }
}

// ─── Reads ──────────────────────────────────────────────────────────────────

/** Most recent chats first, optionally filtered by name or number. */
export async function listChats(accountId: string, q = "", take = 100) {
  const term = q.trim()
  const digits = term.replace(/\D/g, "")
  const chats = await db.waChat.findMany({
    where: term
      ? { accountId, OR: [{ name: { contains: term } }, ...(digits.length >= 3 ? [{ phone: { contains: digits } }] : [])] }
      : { accountId, lastMessageAt: { not: null } },
    orderBy: { lastMessageAt: "desc" },
    take,
  })
  return chats.map(toChatDTO)
}

/** One page of a checked chat's messages, oldest first. `beforeId` pages backwards (keyset on sentAt, id). */
export async function getMessagesPage(chatId: string, beforeId?: string) {
  const rows = await db.waMessage.findMany({
    where: { chatId },
    orderBy: [{ sentAt: "desc" }, { id: "desc" }],
    take: PAGE_SIZE + 1,
    ...(beforeId ? { cursor: { id: beforeId }, skip: 1 } : {}),
    omit: { raw: true },
    include: withSender,
  })
  const hasMore = rows.length > PAGE_SIZE
  return { messages: rows.slice(0, PAGE_SIZE).reverse().map((m) => toMessageDTO({ ...m, raw: null })), hasMore }
}

/** Plain-text transcript of a checked chat's latest messages, for the AI. Oldest first. */
export async function chatTranscript(chatId: string, take = 60) {
  const chat = await db.waChat.findUnique({ where: { id: chatId } })
  if (!chat) return null
  const rows = await db.waMessage.findMany({
    where: { chatId, deletedAt: null },
    orderBy: { sentAt: "desc" },
    take,
    select: { fromMe: true, senderName: true, body: true, type: true, sentAt: true },
  })
  const name = toChatDTO(chat).name
  const lines = rows.reverse().map((m) => `[${m.sentAt.toISOString().slice(0, 16).replace("T", " ")}] ${m.fromMe ? "Us" : (m.senderName ?? name)}: ${preview(m)}`)
  return { name, transcript: lines.join("\n") }
}

/** Finds the 1:1 chat for a phone number in the given (already checked) accounts. Matches on the last 9 digits, so local and international formats meet. */
export async function findChatByPhone(phone: string | null | undefined, accountIds: string[]) {
  const digits = phone?.replace(/\D/g, "") ?? ""
  if (digits.length < 7 || accountIds.length === 0) return null
  return db.waChat.findFirst({ where: { accountId: { in: accountIds }, isGroup: false, phone: { endsWith: digits.slice(-9) } }, orderBy: { lastMessageAt: "desc" } })
}
