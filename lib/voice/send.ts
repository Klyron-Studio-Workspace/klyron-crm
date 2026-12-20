import "server-only"

import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"

import type { CurrentUser } from "@/lib/auth/dal"
import { ensureClientChannel, findAccessibleChannel } from "@/lib/chat/access"
import { postMessage } from "@/lib/chat/send"
import { db } from "@/lib/db"
import { newStorageKey, pathFor } from "@/lib/files/storage"
import { speak, type VoiceId, type VoiceNote } from "@/lib/voice/tts"

/** Saves a generated voice note as a file record (Ogg/Opus, with duration and waveform for the player). */
export async function storeVoiceNote(note: VoiceNote, data: { uploadedById: string; channelId?: string; waAccountId?: string }) {
  const name = `Voice message ${new Date().toISOString().slice(0, 16).replace("T", " ")}.ogg`
  const storageKey = newStorageKey(name)
  const target = pathFor(storageKey)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, note.audio, { flag: "wx" })
  return db.storedFile.create({
    data: {
      storageKey,
      name,
      mimeType: note.mimeType,
      size: BigInt(note.audio.length),
      kind: "AUDIO",
      voiceNote: true,
      durationMs: note.durationMs,
      waveform: note.waveform,
      uploadedById: data.uploadedById,
      channelId: data.channelId ?? null,
      whatsapp: Boolean(data.waAccountId),
      waAccountId: data.waAccountId ?? null,
    },
  })
}

/**
 * Speaks `text` and posts it as a voice message in a CRM chat (team channel, group, DM, or a
 * client's portal chat via clientId), sent as `user`.
 */
export async function sendChatVoiceNote(user: CurrentUser, target: { channelId?: string; clientId?: string }, text: string, voice?: VoiceId) {
  const channelId = target.channelId ?? (target.clientId ? (await ensureClientChannel(target.clientId)).id : null)
  if (!channelId || !(await findAccessibleChannel(user, channelId))) return { ok: false as const, error: "Conversation not found." }
  const note = await speak(text, voice)
  const file = await storeVoiceNote(note, { uploadedById: user.id, channelId })
  const result = await postMessage(user, { channelId, body: "", fileIds: [file.id] })
  return result.ok ? { ok: true as const, channelId, seconds: Math.round(note.durationMs / 1000) } : result
}
