import "server-only"

import { existsSync } from "node:fs"
import { rm } from "node:fs/promises"
import path from "node:path"
import makeWASocket, {
  BufferJSON,
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  getContentType,
  jidNormalizedUser,
  normalizeMessageContent,
  proto,
  type WAMessage,
  // Not a React hook, despite the name.
  useMultiFileAuthState as loadAuthState,
  type WASocket,
} from "baileys"

import { db } from "@/lib/db"
import { deleteStored } from "@/lib/files/storage"
import { accountLabel } from "@/lib/whatsapp/access"
import { applyChats, applyContacts, applyEdit, applyRevoke, chatJidOf, ingestMessages, phoneOf, publishToAccount } from "@/lib/whatsapp/store"
import type { WaStateDTO } from "@/lib/whatsapp/types"

/** Linked-device logins (keys), one folder per account. Losing one only means scanning the QR code again. */
const AUTH_ROOT = path.resolve(/* turbopackIgnore: true */ process.cwd(), process.env.WHATSAPP_AUTH_DIR || "storage/whatsapp-auth")
const authDir = (accountId: string) => path.join(AUTH_ROOT, accountId)

type Runtime = {
  accountId: string
  sock: WASocket | null
  state: WaStateDTO
  /** True after "Unlink" or a stop: don't reconnect. */
  stopped: boolean
  retries: number
  /** Socket events are stored one batch at a time, in order. */
  queue: Promise<unknown>
}

// On globalThis so dev hot reloads and every route share the connections. store.ts reads states from here too.
const g = globalThis as unknown as { whatsappAccounts?: Map<string, Runtime> }
function rt(accountId: string) {
  const all = (g.whatsappAccounts ??= new Map())
  let r = all.get(accountId)
  if (!r) {
    r = { accountId, sock: null, state: { status: "off", qr: null, me: null, error: null }, stopped: true, retries: 0, queue: Promise.resolve() }
    all.set(accountId, r)
  }
  return r
}

function enqueue(r: Runtime, task: () => Promise<unknown>) {
  r.queue = r.queue.then(task).catch((error) => console.error("[whatsapp] storing failed:", error))
  return r.queue
}

function setState(r: Runtime, patch: Partial<WaStateDTO>) {
  r.state = { ...r.state, ...patch }
  void publishToAccount(r.accountId, { type: "wa.state", accountId: r.accountId, state: r.state })
}

const digits = (phone: string | null) => phone?.replace(/\D/g, "") ?? ""

/**
 * The phone just connected. Refuses a number already linked on another account (returns the message);
 * otherwise saves it, first wiping this account's chats and files if it was linked to a different number.
 */
async function claimPhone(accountId: string, phone: string): Promise<string | null> {
  const others = await db.waAccount.findMany({ where: { id: { not: accountId }, phone: { not: null } }, include: { user: { select: { name: true } } } })
  const taken = others.find((a) => digits(a.phone) === digits(phone))
  if (taken) return `This number is already linked as ${accountLabel({ ...taken, ownerName: taken.user?.name })}.`

  const account = await db.waAccount.findUniqueOrThrow({ where: { id: accountId } })
  if (account.phone && digits(account.phone) !== digits(phone)) {
    // A different phone: the old one's history must not show under the new number.
    const files = await db.storedFile.findMany({ where: { waAccountId: accountId }, select: { storageKey: true, hasThumbnail: true } })
    await db.waChat.deleteMany({ where: { accountId } })
    await db.storedFile.deleteMany({ where: { waAccountId: accountId } })
    for (const f of files) await deleteStored(f.storageKey, f.hasThumbnail).catch(() => {})
  }
  await db.waAccount.update({ where: { id: accountId }, data: { phone, linkedAt: new Date() } })
  return null
}

// Baileys logs a lot; keep errors only.
const noop = () => {}
const logger = {
  level: "error",
  child: () => logger,
  trace: noop,
  debug: noop,
  info: noop,
  warn: noop,
  error: (obj: unknown, msg?: string) => console.error("[whatsapp]", msg ?? obj),
}

export const getWaState = (accountId: string): WaStateDTO => rt(accountId).state
export const hasSavedLogin = (accountId: string) => existsSync(path.join(authDir(accountId), "creds.json"))

/** The account's live socket, or null when it isn't connected. */
export function getSocket(accountId: string): WASocket | null {
  const r = rt(accountId)
  return r.state.status === "open" ? r.sock : null
}

/** On server start: reconnects every account with a saved login, a couple of seconds apart. */
export async function startSavedAccounts() {
  const accounts = await db.waAccount.findMany({ select: { id: true } })
  for (const { id } of accounts.filter((a) => hasSavedLogin(a.id))) {
    await startWhatsApp(id).catch((error) => console.error(`[whatsapp] couldn't reconnect ${id}:`, error))
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
}

/** Connects an account (showing a QR code if not linked yet). Safe to call repeatedly. */
export async function startWhatsApp(accountId: string) {
  const r = rt(accountId)
  if (r.sock) return
  r.stopped = false
  setState(r, { status: "connecting", qr: null, error: null })

  const { state: auth, saveCreds } = await loadAuthState(authDir(accountId))
  let version: [number, number, number] | undefined
  try {
    version = (await fetchLatestBaileysVersion()).version
  } catch {
    // Offline or GitHub unreachable: use the version bundled with Baileys.
  }

  const sock = makeWASocket({
    auth,
    version,
    logger: logger as unknown as NonNullable<Parameters<typeof makeWASocket>[0]["logger"]>,
    browser: Browsers.ubuntu("Klyron CRM"),
    // Keep phone notifications working while the CRM is connected.
    markOnlineOnConnect: false,
    syncFullHistory: false,
    // WhatsApp asks for a message again when a recipient couldn't decrypt it.
    getMessage: async (key) => {
      if (!key.id) return undefined
      const row = await db.waMessage.findFirst({ where: { waId: key.id, chat: { accountId } }, select: { raw: true, body: true } })
      if (row?.raw) return (JSON.parse(row.raw, BufferJSON.reviver) as proto.IWebMessageInfo).message ?? undefined
      return row?.body ? { conversation: row.body } : undefined
    },
  })
  r.sock = sock

  sock.ev.process(async (events) => {
    if (events["connection.update"]) {
      const { connection, lastDisconnect, qr } = events["connection.update"]
      if (qr) setState(r, { status: "qr", qr })
      if (connection === "open") {
        r.retries = 0
        const jid = sock.user?.id ? jidNormalizedUser(sock.user.id) : null
        const me = jid ? (phoneOf(jid) ? `+${phoneOf(jid)}` : jid) : null
        const refused = me ? await claimPhone(accountId, me) : null
        if (refused) {
          // One phone in two places would mirror its chats silently: log this link out instead.
          r.stopped = true
          r.sock = null
          await sock.logout().catch(() => {})
          await rm(authDir(accountId), { recursive: true, force: true })
          setState(r, { status: "off", qr: null, me: null, error: refused })
          return
        }
        setState(r, { status: "open", qr: null, me, error: null })
      }
      if (connection === "close") {
        r.sock = null
        const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode
        const linked = Boolean(sock.authState.creds.me)
        if (code === DisconnectReason.loggedOut) {
          // Unlinked from the phone: forget this account's login only; its chats stay.
          await rm(authDir(accountId), { recursive: true, force: true })
          setState(r, { status: "off", qr: null, me: null })
        } else if (r.stopped || (!linked && code !== DisconnectReason.restartRequired)) {
          // Stopped on purpose, or the QR code expired without a scan.
          setState(r, { status: "off", qr: null })
        } else {
          const delay = Math.min(30_000, 1000 * 2 ** r.retries++)
          setState(r, { status: "connecting", qr: null })
          setTimeout(() => void startWhatsApp(accountId), delay)
        }
      }
    }

    if (events["creds.update"]) await saveCreds()

    if (events["messaging-history.set"]) {
      const { chats, contacts, messages } = events["messaging-history.set"]
      void enqueue(r, async () => {
        await ingestMessages(accountId, messages, { live: false, countUnread: false })
        await applyChats(accountId, chats)
        await applyContacts(accountId, contacts)
        await publishToAccount(accountId, { type: "wa.sync", accountId })
      })
    }

    if (events["messages.upsert"]) {
      const { messages, type } = events["messages.upsert"]
      void enqueue(r, () => ingestMessages(accountId, messages, { live: true, countUnread: type === "notify" }))
    }

    if (events["messages.update"]) {
      const updates = events["messages.update"]
      void enqueue(r, async () => {
        for (const { key, update } of updates) {
          const chatJid = chatJidOf(key)
          if (!chatJid || !key.id) continue
          if (update.message === null || update.messageStubType === proto.WebMessageInfo.StubType.REVOKE) {
            await applyRevoke(accountId, chatJid, key.id, true)
            continue
          }
          const edited = update.message?.editedMessage?.message?.protocolMessage?.editedMessage ?? update.message?.protocolMessage?.editedMessage
          const text = edited?.conversation ?? edited?.extendedTextMessage?.text ?? edited?.imageMessage?.caption ?? edited?.videoMessage?.caption
          if (text != null) await applyEdit(accountId, chatJid, key.id, text, true)
        }
      })
    }

    if (events["contacts.upsert"]) {
      const contacts = events["contacts.upsert"]
      void enqueue(r, () => applyContacts(accountId, contacts))
    }
    if (events["contacts.update"]) {
      const contacts = events["contacts.update"]
      void enqueue(r, () => applyContacts(accountId, contacts))
    }
    if (events["chats.upsert"]) {
      const chats = events["chats.upsert"]
      void enqueue(r, () => applyChats(accountId, chats))
    }
    if (events["chats.update"]) {
      const chats = events["chats.update"]
      void enqueue(r, () => applyChats(accountId, chats))
    }
  })
}

/** Disconnects an account. `logout` also unlinks the device from the phone and deletes the saved login. */
export async function stopWhatsApp(accountId: string, { logout }: { logout: boolean }) {
  const r = rt(accountId)
  r.stopped = true
  const sock = r.sock
  r.sock = null
  if (sock) {
    if (logout) await sock.logout().catch(() => {})
    else sock.end(undefined)
  }
  if (logout) await rm(authDir(accountId), { recursive: true, force: true })
  setState(r, { status: "off", qr: null, ...(logout ? { me: null } : {}) })
}

/** Waits for an account's queued writes, e.g. so a just-sent message is stored before the action returns. */
export const flushWhatsApp = (accountId: string): Promise<unknown> => rt(accountId).queue

/** Stickers (and some older media) carry a url on a.whatsapp.net, which doesn't resolve. The file is on the regular media host under its directPath. */
function fixMediaUrl(message: WAMessage) {
  const content = normalizeMessageContent(message.message)
  const type = content && getContentType(content)
  const media = type ? (content[type] as { url?: string | null; directPath?: string | null } | undefined) : undefined
  if (media?.directPath && !media.url?.startsWith("https://mmg.whatsapp.net/")) media.url = `https://mmg.whatsapp.net${media.directPath}`
  return message
}

/**
 * Streams a stored media message's file from WhatsApp. Media links expire after a while; when a
 * download fails and WhatsApp is connected, the phone is asked to upload the file again and the
 * download is retried once. (Baileys' own retry never fires: it checks a field its errors don't set.)
 */
export async function downloadMedia(accountId: string, raw: string) {
  const message = fixMediaUrl(JSON.parse(raw, BufferJSON.reviver) as WAMessage)
  try {
    return await downloadMediaMessage(message, "stream", {})
  } catch (error) {
    const sock = getSocket(accountId)
    if (!sock) throw error
    const refreshed = fixMediaUrl(await sock.updateMediaMessage(message))
    return downloadMediaMessage(refreshed, "stream", {})
  }
}
