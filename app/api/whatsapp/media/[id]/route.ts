import { Readable } from "node:stream"

import { getCurrentUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { kindFor, newStorageKey, processImage, writeUpload } from "@/lib/files/storage"
import { canUseAccount } from "@/lib/whatsapp/access"
import { downloadMedia } from "@/lib/whatsapp/client"
import { labelFor } from "@/lib/whatsapp/store"

// One download per message at a time, even if the page asks twice.
const inflight = new Map<string, Promise<string | null>>()

async function cacheMedia(messageId: string, accountId: string, m: { raw: string; mediaMime: string; mediaName: string | null; type: string }) {
  const name = m.mediaName ?? `${labelFor(m.type)}.${m.mediaMime.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin"}`
  const storageKey = newStorageKey(name)
  try {
    const stream = await downloadMedia(accountId, m.raw)
    const size = await writeUpload(Readable.toWeb(stream) as ReadableStream<Uint8Array>, storageKey)
    const kind = kindFor(m.mediaMime)
    const image = kind === "IMAGE" ? await processImage(storageKey) : null
    const file = await db.storedFile.create({
      data: {
        storageKey,
        name: name.slice(0, 255),
        mimeType: m.mediaMime,
        size: BigInt(size),
        kind,
        width: image?.width ?? null,
        height: image?.height ?? null,
        hasThumbnail: Boolean(image),
        whatsapp: true,
        waAccountId: accountId,
      },
    })
    await db.waMessage.update({ where: { id: messageId }, data: { fileId: file.id } })
    return file.id
  } catch (error) {
    console.error("[whatsapp] media download failed:", error instanceof Error ? error.message : error)
    return null
  }
}

/**
 * WhatsApp media, downloaded the first time someone opens it and kept in storage after that.
 * Redirects to /api/files/<id>, which handles previews, Range requests and downloads
 * (query string such as ?thumb=1 is passed along).
 */
export async function GET(request: Request, { params }: RouteContext<"/api/whatsapp/media/[id]">) {
  const user = await getCurrentUser()
  if (!user) return new Response("Not found", { status: 404 })
  const { id } = await params
  const m = await db.waMessage.findUnique({
    where: { id },
    select: { fileId: true, raw: true, mediaMime: true, mediaName: true, type: true, deletedAt: true, chat: { select: { account: true } } },
  })
  // Same rule as requireChat: someone who can't use the account gets a plain 404.
  if (!m || m.deletedAt || !m.mediaMime || !canUseAccount(user, m.chat.account)) return new Response("Not found", { status: 404 })

  let fileId = m.fileId
  if (!fileId) {
    if (!m.raw) return new Response("Not found", { status: 404 })
    let pending = inflight.get(id)
    if (!pending) {
      pending = cacheMedia(id, m.chat.account.id, { raw: m.raw, mediaMime: m.mediaMime, mediaName: m.mediaName, type: m.type }).finally(() => inflight.delete(id))
      inflight.set(id, pending)
    }
    fileId = await pending
  }
  if (!fileId) return new Response("Couldn't download this file from WhatsApp. It may have expired on the phone.", { status: 502 })

  const url = new URL(request.url)
  return new Response(null, { status: 307, headers: { Location: `/api/files/${fileId}${url.search}`, "Cache-Control": "private, no-store" } })
}
