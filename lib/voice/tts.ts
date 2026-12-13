import "server-only"

import { spawn } from "node:child_process"

/**
 * Local text-to-speech with Kokoro-82M (open source, Apache 2.0), run on the CPU inside the
 * app process. Nothing is sent to an outside service. The model downloads once (~330 MB with
 * KOKORO_DTYPE=fp32, ~90 MB with q8) and is cached by transformers.js.
 * Measured on an i7-6500U: fp32 makes speech about as fast as it plays; q8 is about half that speed.
 */
const MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX"

export const VOICES = {
  af_heart: "Heart (US, female)",
  af_bella: "Bella (US, female)",
  af_nicole: "Nicole (US, female, soft)",
  af_sarah: "Sarah (US, female)",
  am_michael: "Michael (US, male)",
  am_adam: "Adam (US, male)",
  am_fenrir: "Fenrir (US, male)",
  bf_emma: "Emma (UK, female)",
  bf_isabella: "Isabella (UK, female)",
  bm_george: "George (UK, male)",
  bm_lewis: "Lewis (UK, male)",
} as const
export type VoiceId = keyof typeof VOICES
export const voiceIds = Object.keys(VOICES) as VoiceId[]
export const defaultVoice = (): VoiceId => (voiceIds.includes(process.env.KOKORO_VOICE as VoiceId) ? (process.env.KOKORO_VOICE as VoiceId) : "af_heart")

/** About a minute of speech. Longer text is better sent as a written message. */
export const MAX_SPEECH_CHARS = 1000

type Kokoro = Awaited<ReturnType<typeof import("kokoro-js").KokoroTTS.from_pretrained>>
type VoiceState = { model?: Promise<Kokoro>; queue: Promise<unknown> }
const g = globalThis as unknown as { klyronVoice?: VoiceState }
const state = () => (g.klyronVoice ??= { queue: Promise.resolve() })

function model() {
  const s = state()
  s.model ??= import("kokoro-js").then(({ KokoroTTS }) =>
    KokoroTTS.from_pretrained(MODEL, { dtype: process.env.KOKORO_DTYPE === "q8" ? "q8" : "fp32", device: "cpu" })
  )
  // A failed load (e.g. offline on first run) is retried next time.
  s.model.catch(() => (s.model = undefined))
  return s.model
}

/** One synthesis at a time: it uses the whole CPU, and parallel runs only slow each other down. */
function serial<T>(task: () => Promise<T>): Promise<T> {
  const s = state()
  const result = s.queue.then(task, task)
  s.queue = result.catch(() => {})
  return result
}

/** Encodes mono float PCM as an Ogg/Opus voice note (what WhatsApp expects). Needs ffmpeg (FFMPEG_PATH or on PATH). */
function toOggOpus(pcm: Float32Array, sampleRate: number) {
  return new Promise<Buffer>((resolve, reject) => {
    const ffmpeg = spawn(/* turbopackIgnore: true */ process.env.FFMPEG_PATH || "ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-f", "f32le", "-ar", String(sampleRate), "-ac", "1", "-i", "pipe:0",
      "-c:a", "libopus", "-b:a", "32k", "-application", "voip", "-ar", "48000", "-ac", "1",
      "-f", "ogg", "pipe:1",
    ])
    const out: Buffer[] = []
    let err = ""
    ffmpeg.stdout.on("data", (chunk: Buffer) => out.push(chunk))
    ffmpeg.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()))
    ffmpeg.on("error", (error) => reject(new Error(`ffmpeg couldn't start (${error.message}). Install ffmpeg or set FFMPEG_PATH.`)))
    ffmpeg.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg failed: ${err.trim() || `exit ${code}`}`))))
    ffmpeg.stdin.end(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength))
  })
}

/** Peak level per slice, scaled 0–100, for the voice note's waveform bars. */
function waveform(pcm: Float32Array, bars: number) {
  const size = Math.max(1, Math.floor(pcm.length / bars))
  const peaks = Array.from({ length: bars }, (_, i) => {
    let peak = 0
    for (let j = i * size; j < Math.min(pcm.length, (i + 1) * size); j++) peak = Math.max(peak, Math.abs(pcm[j]))
    return peak
  })
  const max = Math.max(...peaks, 1e-6)
  return peaks.map((p) => Math.round((p / max) * 100))
}

export type VoiceNote = { audio: Buffer; mimeType: "audio/ogg"; durationMs: number; waveform: number[] }

/** Speaks `text` with a local voice and returns an Ogg/Opus voice note. */
export function speak(text: string, voice: VoiceId = defaultVoice()): Promise<VoiceNote> {
  const clean = text.replace(/\s+/g, " ").trim()
  if (!clean) throw new Error("There's nothing to say.")
  if (clean.length > MAX_SPEECH_CHARS) throw new Error(`Voice messages can be up to ${MAX_SPEECH_CHARS} characters (about a minute).`)
  return serial(async () => {
    const tts = await model()
    // Kokoro reads up to ~500 phonemes at a time, so longer text goes sentence by sentence.
    const parts: Float32Array[] = []
    let sampleRate = 24_000
    for (const chunk of chunks(clean)) {
      const result = await tts.generate(chunk, { voice })
      sampleRate = result.sampling_rate
      parts.push(result.audio as Float32Array, new Float32Array(Math.round(sampleRate * 0.12)))
    }
    const pcm = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
    let offset = 0
    for (const part of parts) {
      pcm.set(part, offset)
      offset += part.length
    }
    return {
      audio: await toOggOpus(pcm, sampleRate),
      mimeType: "audio/ogg" as const,
      durationMs: Math.round((pcm.length / sampleRate) * 1000),
      waveform: waveform(pcm, 64),
    }
  })
}

/** Sentences grouped into pieces of at most ~250 characters. */
function chunks(text: string, max = 250) {
  const sentences = text.match(/[^.!?]+[.!?]*\s*/g) ?? [text]
  const out: string[] = []
  for (const sentence of sentences) {
    const last = out.at(-1)
    if (last && last.length + sentence.length <= max) out[out.length - 1] = last + sentence
    else for (let i = 0; i < sentence.length; i += max) out.push(sentence.slice(i, i + max))
  }
  return out.map((c) => c.trim()).filter(Boolean)
}
