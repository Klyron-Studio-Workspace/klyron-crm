// Client-safe WhatsApp shapes.

export type WaStatus = "off" | "connecting" | "qr" | "open"

export type WaStateDTO = { status: WaStatus; qr: string | null; me: string | null }

export type WaChatDTO = {
  jid: string
  name: string
  phone: string | null
  isGroup: boolean
  unread: number
  lastMessageAt: string | null
  lastPreview: string | null
}

export type WaMessageDTO = {
  id: string
  chatJid: string
  fromMe: boolean
  senderName: string | null
  body: string | null
  type: string
  media: { mime: string; name: string | null } | null
  sentAt: string
  editedAt: string | null
  deleted: boolean
}

/** WhatsApp only allows editing your own messages for about 15 minutes. */
export const WA_EDIT_WINDOW_MS = 15 * 60 * 1000

export const waChatHref = (jid: string) => `/chat/whatsapp/${encodeURIComponent(jid)}`
