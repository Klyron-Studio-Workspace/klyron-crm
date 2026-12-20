// Client-safe WhatsApp shapes.

export type WaStatus = "off" | "connecting" | "qr" | "open"

/** `error`: why the last link attempt was refused (e.g. the number is already linked elsewhere). */
export type WaStateDTO = { status: WaStatus; qr: string | null; me: string | null; error: string | null }

export type WaAccountDTO = { id: string; kind: "COMPANY" | "PERSONAL"; label: string; phone: string | null; state: WaStateDTO; canManage: boolean }

export type WaChatDTO = {
  id: string
  accountId: string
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
  chatId: string
  fromMe: boolean
  /** Team member who sent it from the CRM. */
  sentBy: string | null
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

export const waChatHref = (chatId: string) => `/chat/whatsapp/${encodeURIComponent(chatId)}`
