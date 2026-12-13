"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { CheckIcon, CircleAlertIcon, LoaderIcon, SendIcon, ShieldAlertIcon, SquareIcon, XIcon } from "lucide-react"

import { AiMobileChatList } from "@/components/ai/ai-chat-list"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import type { AiConversationDTO, AiMessageDTO, AiStreamEvent } from "@/lib/ai/types"
import { cn } from "@/lib/utils"

const EXAMPLES = [
  "What needs my attention today?",
  "Which invoices are overdue?",
  "Summarise the latest on our biggest open lead.",
  "Draft a proposal for a new website for one of our leads.",
]

// CRM paths and web links in replies become clickable.
const LINK = /(\/(?:leads|clients|projects|finance\/(?:invoices|proposals)|whiteboard|chat\/whatsapp)\/[\w%@.-]+|https?:\/\/[^\s)]+)/g

function Linkified({ text }: { text: string }) {
  return text.split(LINK).map((part, i) =>
    i % 2 === 1 ? (
      part.startsWith("/") ? (
        <Link key={i} href={part} className="link break-all">
          {part}
        </Link>
      ) : (
        <a key={i} href={part} target="_blank" rel="noreferrer" className="link break-all">
          {part}
        </a>
      )
    ) : (
      <React.Fragment key={i}>{part}</React.Fragment>
    )
  )
}

function errorText(content: string | null) {
  try {
    return (JSON.parse(content ?? "") as { error?: string }).error ?? null
  } catch {
    return null
  }
}

const formatValue = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value))

/** Card for actions that need an OK (deleting, money). Runs exactly what it shows. */
function ApprovalCard({ message, busy, onDecide }: { message: AiMessageDTO; busy: boolean; onDecide: (approve: boolean) => void }) {
  const pending = message.approval === "PENDING"
  return (
    <div className={cn("rounded-lg border p-3 text-sm", pending ? "border-warning/40 bg-warning-tint" : "border-border bg-surface")}>
      <p className="flex items-center gap-2 font-medium">
        <ShieldAlertIcon aria-hidden className="size-4 text-warning" />
        {pending ? `Approve: ${message.toolLabel}?` : `${message.approval === "APPROVED" ? "Approved" : "Declined"}: ${message.toolLabel}`}
      </p>
      {message.toolArgs && (
        <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
          {Object.entries(message.toolArgs).map(([key, value]) => (
            <React.Fragment key={key}>
              <dt className="text-muted-foreground">{key}</dt>
              <dd className="break-words">{formatValue(value)}</dd>
            </React.Fragment>
          ))}
        </dl>
      )}
      {message.approval === "APPROVED" && message.isError && <p className="mt-2 text-xs text-primary-strong">{errorText(message.content) ?? "It didn't work."}</p>}
      {pending && (
        <div className="mt-3 flex gap-2">
          <Button size="sm" disabled={busy} onClick={() => onDecide(true)}>
            <CheckIcon /> Approve
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onDecide(false)}>
            <XIcon /> Decline
          </Button>
        </div>
      )}
    </div>
  )
}

function ToolLine({ message }: { message: AiMessageDTO }) {
  const error = message.isError ? errorText(message.content) : null
  return (
    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
      {message.isError ? <CircleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0 text-primary" /> : <CheckIcon aria-hidden className="mt-px size-3.5 shrink-0 text-success" />}
      <span>
        {message.toolLabel}
        {error && <span className="text-primary-strong">: {error}</span>}
      </span>
    </p>
  )
}

type LocalItem = AiMessageDTO & { local?: boolean }

const localText = (content: string): LocalItem => ({
  id: `local-${Math.random().toString(36).slice(2)}`,
  role: "ASSISTANT",
  content,
  toolName: null,
  toolLabel: null,
  toolArgs: null,
  approval: null,
  isError: false,
  createdAt: new Date().toISOString(),
  local: true,
})

type AiChatProps = {
  conversationId: string | null
  initialMessages: AiMessageDTO[]
  conversations: AiConversationDTO[]
  title: string
  configured: boolean
}

function AiChat({ conversationId, initialMessages, conversations, title, configured }: AiChatProps) {
  const router = useRouter()
  const [items, setItems] = React.useState<LocalItem[]>(initialMessages)
  const [draft, setDraft] = React.useState("")
  const [streamText, setStreamText] = React.useState("")
  const [running, setRunning] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const abortRef = React.useRef<AbortController | null>(null)
  const textRef = React.useRef("")

  // Fresh server data (after a reply finishes) replaces the local copy.
  const [lastInitial, setLastInitial] = React.useState(initialMessages)
  if (initialMessages !== lastInitial) {
    setLastInitial(initialMessages)
    if (!busy) setItems(initialMessages)
  }

  React.useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 200) el.scrollTop = el.scrollHeight
  }, [items, streamText, running])
  React.useLayoutEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [])

  function flushText() {
    const text = textRef.current
    textRef.current = ""
    setStreamText("")
    if (text.trim()) setItems((prev) => [...prev, localText(text)])
  }

  async function stream(body: object) {
    setBusy(true)
    setError(null)
    const controller = new AbortController()
    abortRef.current = controller
    let createdId: string | null = null
    try {
      const response = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (!response.ok || !response.body) {
        const data = (await response.json().catch(() => null)) as { error?: string } | null
        setError(data?.error ?? "Something went wrong. Try again.")
        return
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ""
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += value
        const lines = buffer.split("\n")
        buffer = lines.pop() ?? ""
        for (const line of lines) {
          if (!line.trim()) continue
          const event = JSON.parse(line) as AiStreamEvent
          if (event.type === "conversation") createdId = event.id
          else if (event.type === "text") {
            textRef.current += event.delta
            setStreamText(textRef.current)
            setRunning(null)
          } else if (event.type === "step") flushText()
          else if (event.type === "tool.start") {
            flushText()
            setRunning(event.label)
          } else if (event.type === "message") {
            flushText()
            setRunning(null)
            setItems((prev) => {
              const index = prev.findIndex((m) => m.id === event.message.id)
              if (index === -1) return [...prev.filter((m) => !(m.local && m.role === "USER")), event.message]
              const next = [...prev]
              next[index] = event.message
              return next
            })
          } else if (event.type === "error") setError(event.message)
        }
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) setError("Lost the connection. Your chat is saved; reload to see where it got to.")
    } finally {
      flushText()
      setRunning(null)
      setBusy(false)
      abortRef.current = null
      if (createdId) router.replace(`/ai/${createdId}`)
      else router.refresh()
    }
  }

  function send(text: string) {
    const message = text.trim()
    if (!message || busy) return
    setDraft("")
    // Shown at once; replaced by the saved copy when the server echoes it.
    setItems((prev) => [...prev, { ...localText(message), role: "USER" }])
    void stream({ conversationId, message })
  }

  const visible = items.filter((m) => m.role !== "ASSISTANT" || m.content?.trim())

  return (
    <section aria-label={title} className="flex min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <AiMobileChatList conversations={conversations} />
        <h2 className="truncate text-sm font-semibold">{title}</h2>
      </header>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto" role="log" aria-live="polite" aria-label="Conversation">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6">
          {visible.length === 0 && !busy && (
            <div className="flex flex-col items-center gap-4 py-12 text-center">
              <p className="text-lg font-semibold">What can I help with?</p>
              <p className="max-w-md text-sm text-muted-foreground">
                Ask about leads, clients, projects and invoices, or tell me what to change. I can only see and do what your role allows,
                and I&rsquo;ll ask before deleting anything or touching payments.
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                {EXAMPLES.map((example) => (
                  <Button key={example} variant="outline" size="sm" disabled={!configured} onClick={() => send(example)}>
                    {example}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {visible.map((m) =>
            m.role === "USER" ? (
              <div key={m.id} className="ml-auto max-w-[85%] rounded-2xl bg-muted px-4 py-2 text-sm whitespace-pre-wrap">
                {m.content}
              </div>
            ) : m.role === "ASSISTANT" ? (
              <div key={m.id} className="text-sm leading-relaxed whitespace-pre-wrap">
                <Linkified text={m.content ?? ""} />
              </div>
            ) : m.approval ? (
              <ApprovalCard key={m.id} message={m} busy={busy} onDecide={(approve) => void stream({ conversationId, decision: { messageId: m.id, approve } })} />
            ) : (
              <ToolLine key={m.id} message={m} />
            )
          )}

          {streamText && (
            <div className="text-sm leading-relaxed whitespace-pre-wrap">
              <Linkified text={streamText} />
            </div>
          )}
          {busy && !streamText && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <LoaderIcon aria-hidden className="size-3.5 animate-spin" />
              {running ? `${running}…` : "Thinking…"}
            </p>
          )}
          {error && <p className="rounded-lg border border-destructive/30 bg-destructive-tint px-3 py-2 text-sm text-primary-strong">{error}</p>}
        </div>
      </div>

      <div className="border-t border-border bg-background px-3 pt-2 pb-3">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            send(draft)
          }}
          className="mx-auto flex max-w-3xl items-end gap-2"
        >
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                send(draft)
              }
            }}
            rows={1}
            maxLength={20_000}
            disabled={!configured}
            placeholder={configured ? "Ask Klyron AI or tell it what to do" : "AI isn't set up on this server (GROQ_API_KEY is missing)."}
            aria-label="Message"
            className="max-h-48 min-h-10 flex-1 resize-none"
          />
          {busy ? (
            <Button type="button" size="icon" variant="outline" aria-label="Stop" onClick={() => abortRef.current?.abort()}>
              <SquareIcon />
            </Button>
          ) : (
            <Button type="submit" size="icon" disabled={!draft.trim() || !configured} aria-label="Send">
              <SendIcon />
            </Button>
          )}
        </form>
      </div>
    </section>
  )
}

export { AiChat }
