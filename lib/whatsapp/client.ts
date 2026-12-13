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
import { applyChats, applyContacts, applyEdit, applyRevoke, chatJidOf, ingestMessages, phoneOf, publishToOwners } from "@/lib/whatsapp/store"
import type { WaStateDTO } from "@/lib/whatsapp/types"

/** Linked-device login (keys). Losing it only means scanning the QR code again. */
const AUTH_DIR = path.resolve(/* turbopackIgnore: true */ process.cwd(), process.env.WHATSAPP_AUTH_DIR || "storage/whatsapp-auth")

type Runtime = {
  sock: WASocket | null
  state: WaStateDTO
  /** True after "Unlink" or a stop: don't reconnect. */
  stopped: boolean
  retries: number
  /** Socket events are stored one batch at a time, in order. */
  queue: Promise<unknown>
}

// On globalThis so dev hot reloads and every route share one connection.
const g = globalThis as unknown as { whatsapp?: Runtime }
const rt = () => (g.whatsapp ??= { sock: null, state: { status: "off", qr: null, me: null }, stopped: true, retries: 0, queue: Promise.resolve() })

function enqueue(task: () => Promise<unknown>) {
  const r = rt()
  r.queue = r.queue.then(task).catch((error) => console.error("[whatsapp] storing failed:", error))
  return r.queue
}

function setState(patch: Partial<WaStateDTO>) {
  const r = rt()
  r.state = { ...r.state, ...patch }
  void publishToOwners({ type: "wa.state", state: r.state })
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

export const getWaState = () => rt().state
export const hasSavedLogin = () => existsSync(path.join(AUTH_DIR, "creds.json"))

/** The live socket, or null when WhatsApp isn't connected. */
export function getSocket() {
  const r = rt()
  return r.state.status === "open" ? r.sock : null
}

/** Connects (showing a QR code if not linked yet). Safe to call repeatedly. */
export async function startWhatsApp() {
  const r = rt()
  if (r.sock) return
  r.stopped = false
  setState({ status: "connecting", qr: null })

  const { state: auth, saveCreds } = await loadAuthState(AUTH_DIR)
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
      const row = await db.waMessage.findFirst({ where: { waId: key.id }, select: { raw: true, body: true } })
      if (row?.raw) return (JSON.parse(row.raw, BufferJSON.reviver) as proto.IWebMessageInfo).message ?? undefined
      return row?.body ? { conversation: row.body } : undefined
    },
  })
  r.sock = sock

  sock.ev.process(async (events) => {
    if (events["connection.update"]) {
      const { connection, lastDisconnect, qr } = events["connection.update"]
      if (qr) setState({ status: "qr", qr })
      if (connection === "open") {
        r.retries = 0
        const me = sock.user?.id ? jidNormalizedUser(sock.user.id) : null
        setState({ status: "open", qr: null, me: me ? (phoneOf(me) ? `+${phoneOf(me)}` : me) : null })
      }
      if (connection === "close") {
        r.sock = null
        const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode
        const linked = Boolean(sock.authState.creds.me)
        if (code === DisconnectReason.loggedOut) {
          // Unlinked from the phone: forget the login.
          await rm(AUTH_DIR, { recursive: true, force: true })
          setState({ status: "off", qr: null, me: null })
        } else if (r.stopped || (!linked && code !== DisconnectReason.restartRequired)) {
          // Stopped on purpose, or the QR code expired without a scan.
          setState({ status: "off", qr: null })
        } else {
          const delay = Math.min(30_000, 1000 * 2 ** r.retries++)
          setState({ status: "connecting", qr: null })
          setTimeout(() => void startWhatsApp(), delay)
        }
      }
    }

    if (events["creds.update"]) await saveCreds()

    if (events["messaging-history.set"]) {
      const { chats, contacts, messages } = events["messaging-history.set"]
      void enqueue(async () => {
        await ingestMessages(messages, { live: false, countUnread: false })
        await applyChats(chats)
        await applyContacts(contacts)
        await publishToOwners({ type: "wa.sync" })
      })
    }

    if (events["messages.upsert"]) {
      const { messages, type } = events["messages.upsert"]
      void enqueue(() => ingestMessages(messages, { live: true, countUnread: type === "notify" }))
    }

    if (events["messages.update"]) {
      const updates = events["messages.update"]
      void enqueue(async () => {
        for (const { key, update } of updates) {
          const chatJid = chatJidOf(key)
          if (!chatJid || !key.id) continue
          if (update.message === null || update.messageStubType === proto.WebMessageInfo.StubType.REVOKE) {
            await applyRevoke(chatJid, key.id, true)
            continue
          }
          const edited = update.message?.editedMessage?.message?.protocolMessage?.editedMessage ?? update.message?.protocolMessage?.editedMessage
          const text = edited?.conversation ?? edited?.extendedTextMessage?.text ?? edited?.imageMessage?.caption ?? edited?.videoMessage?.caption
          if (text != null) await applyEdit(chatJid, key.id, text, true)
        }
      })
    }

    if (events["contacts.upsert"]) {
      const contacts = events["contacts.upsert"]
      void enqueue(() => applyContacts(contacts))
    }
    if (events["contacts.update"]) {
      const contacts = events["contacts.update"]
      void enqueue(() => applyContacts(contacts))
    }
    if (events["chats.upsert"]) {
      const chats = events["chats.upsert"]
      void enqueue(() => applyChats(chats))
    }
    if (events["chats.update"]) {
      const chats = events["chats.update"]
      void enqueue(() => applyChats(chats))
    }
  })
}

/** Disconnects. `logout` also unlinks the device from the phone and deletes the saved login. */
export async function stopWhatsApp({ logout }: { logout: boolean }) {
  const r = rt()
  r.stopped = true
  const sock = r.sock
  r.sock = null
  if (sock) {
    if (logout) await sock.logout().catch(() => {})
    else sock.end(undefined)
  }
  if (logout) await rm(AUTH_DIR, { recursive: true, force: true })
  setState({ status: "off", qr: null, ...(logout ? { me: null } : {}) })
}

/** Waits for queued writes, e.g. so a just-sent message is stored before the action returns. */
export const flushWhatsApp = () => rt().queue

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
export async function downloadMedia(raw: string) {
  const message = fixMediaUrl(JSON.parse(raw, BufferJSON.reviver) as WAMessage)
  try {
    return await downloadMediaMessage(message, "stream", {})
  } catch (error) {
    const sock = getSocket()
    if (!sock) throw error
    const refreshed = fixMediaUrl(await sock.updateMediaMessage(message))
    return downloadMediaMessage(refreshed, "stream", {})
  }
}
