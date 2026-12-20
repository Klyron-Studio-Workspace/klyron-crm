"use client"

import * as React from "react"
import { DownloadIcon, MoreHorizontalIcon, PencilIcon, SendIcon, Trash2Icon, XIcon } from "lucide-react"

import { useRealtime } from "@/components/realtime/realtime-provider"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Textarea } from "@/components/ui/textarea"
import { useToast } from "@/components/ui/toast"
import { deleteWhatsApp, editWhatsApp, loadOlderWhatsApp, markWhatsAppRead, sendWhatsApp } from "@/lib/actions/whatsapp"
import { dayKey, formatDate, formatTime } from "@/lib/format"
import { cn } from "@/lib/utils"
import { WA_EDIT_WINDOW_MS, type WaMessageDTO } from "@/lib/whatsapp/types"

const mediaUrl = (id: string) => `/api/whatsapp/media/${id}`

function Media({ message }: { message: WaMessageDTO }) {
  const media = message.media!
  // Nothing downloads until the item is on screen (lazy image) or played (preload="none").
  if (media.mime.startsWith("image/")) {
    return (
      <a href={mediaUrl(message.id)} target="_blank" rel="noreferrer" className="block">
        {/* eslint-disable-next-line @next/next/no-img-element -- authenticated, lazily downloaded media */}
        <img
          // Stickers are small and may be animated; the preview would freeze them.
          src={message.type === "stickerMessage" ? mediaUrl(message.id) : `${mediaUrl(message.id)}?thumb=1`}
          alt={message.type === "stickerMessage" ? "Sticker" : (message.body ?? "Photo")}
          loading="lazy"
          decoding="async"
          className={cn("rounded-md bg-muted object-cover", message.type === "stickerMessage" ? "size-32 bg-transparent" : "max-h-80 w-full max-w-72 min-h-24")}
        />
      </a>
    )
  }
  if (media.mime.startsWith("video/")) return <video controls preload="none" src={mediaUrl(message.id)} className="max-h-80 w-full max-w-72 rounded-md bg-black" />
  if (media.mime.startsWith("audio/")) return <audio controls preload="none" src={mediaUrl(message.id)} className="w-64 max-w-full" />
  return (
    <a href={`${mediaUrl(message.id)}?download=1`} className="flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm hover:bg-muted">
      <DownloadIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate">{media.name ?? "Document"}</span>
    </a>
  )
}

type WaThreadProps = {
  chatId: string
  accountId: string
  isGroup: boolean
  /** Company threads show which team member sent each CRM message. */
  showSender: boolean
  initialMessages: WaMessageDTO[]
  initialHasMore: boolean
  connected: boolean
  /** Filled by the AI "Draft reply" button. */
  draftRequest: { text: string; at: number } | null
}

function WaThread({ chatId, accountId, isGroup, showSender, initialMessages, initialHasMore, connected, draftRequest }: WaThreadProps) {
  const toast = useToast()
  const [messages, setMessages] = React.useState(initialMessages)
  const [hasMore, setHasMore] = React.useState(initialHasMore)
  const [loadingOlder, startLoadingOlder] = React.useTransition()
  const [sending, startSending] = React.useTransition()
  const [draft, setDraft] = React.useState("")
  const [editing, setEditing] = React.useState<WaMessageDTO | null>(null)
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const inputRef = React.useRef<HTMLTextAreaElement>(null)
  const stickToBottom = React.useRef(true)

  const [lastDraft, setLastDraft] = React.useState(draftRequest)
  if (draftRequest !== lastDraft) {
    setLastDraft(draftRequest)
    if (draftRequest) {
      setEditing(null)
      setDraft(draftRequest.text)
    }
  }

  const markRead = React.useCallback(() => {
    if (document.visibilityState === "visible") void markWhatsAppRead(chatId)
  }, [chatId])
  React.useEffect(() => {
    markRead()
    document.addEventListener("visibilitychange", markRead)
    return () => document.removeEventListener("visibilitychange", markRead)
  }, [markRead])

  React.useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [messages])

  useRealtime((event) => {
    if (!event.type.startsWith("wa.") || !("accountId" in event) || event.accountId !== accountId) return
    if (event.type === "wa.message" && event.message.chatId === chatId) {
      // One send can arrive twice (the second with sentBy), so replace by id rather than append.
      const message = event.message
      setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev.map((m) => (m.id === message.id ? message : m)) : [...prev, message]))
      if (event.message.fromMe) stickToBottom.current = true
      else markRead()
    }
    if (event.type === "wa.message.update" && event.message.chatId === chatId) {
      setMessages((prev) => prev.map((m) => (m.id === event.message.id ? event.message : m)))
    }
  })

  // Older pages load when the reader scrolls near the top (50 at a time).
  const loadingRef = React.useRef(false)
  const loadOlder = React.useCallback(() => {
    const el = scrollRef.current
    const first = messages[0]
    if (!el || !first || loadingRef.current) return
    loadingRef.current = true
    const previousHeight = el.scrollHeight
    startLoadingOlder(async () => {
      try {
        const page = await loadOlderWhatsApp(chatId, first.id)
        stickToBottom.current = false
        setMessages((prev) => [...page.messages, ...prev])
        setHasMore(page.hasMore)
        requestAnimationFrame(() => {
          el.scrollTop = el.scrollHeight - previousHeight
        })
      } finally {
        loadingRef.current = false
      }
    })
  }, [chatId, messages])
  const sentinelRef = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    const root = scrollRef.current
    const sentinel = sentinelRef.current
    if (!hasMore || !root || !sentinel) return
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && loadOlder(), { root, rootMargin: "400px 0px 0px 0px" })
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [hasMore, loadOlder])

  function submit() {
    const text = draft.trim()
    if (!text || sending) return
    startSending(async () => {
      const result = editing ? await editWhatsApp(editing.id, text) : await sendWhatsApp(chatId, text)
      if (!result.ok) {
        toast.add({ type: "error", title: editing ? "Couldn't edit message" : "Couldn't send message", description: result.error })
        return
      }
      setDraft("")
      setEditing(null)
      stickToBottom.current = true
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-4"
        role="log"
        aria-live="polite"
        aria-label="Messages"
      >
        {hasMore && (
          <div ref={sentinelRef} className="mb-2 flex justify-center">
            <Button variant="ghost" size="sm" disabled={loadingOlder} onClick={loadOlder}>
              {loadingOlder ? "Loading…" : "Load earlier messages"}
            </Button>
          </div>
        )}
        {messages.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted-foreground">No messages stored for this chat yet.</p>
        ) : (
          <ol className="flex flex-col gap-1">
            {messages.map((message, index) => {
              const previous = messages[index - 1]
              const sent = new Date(message.sentAt)
              const newDay = !previous || dayKey(new Date(previous.sentAt)) !== dayKey(sent)
              const canEdit = message.fromMe && !message.deleted && !message.media
              return (
                <React.Fragment key={message.id}>
                  {newDay && (
                    <li role="separator" suppressHydrationWarning className="my-3 flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
                      {formatDate(sent)}
                    </li>
                  )}
                  <li className={cn("group/msg flex [contain-intrinsic-size:auto_56px] [content-visibility:auto]", message.fromMe ? "justify-end" : "justify-start")}>
                    <div
                      className={cn(
                        "relative max-w-[min(85%,36rem)] rounded-lg px-3 py-1.5 text-sm",
                        message.fromMe ? "bg-primary-tint text-foreground" : "bg-muted",
                        editing?.id === message.id && "ring-2 ring-primary"
                      )}
                    >
                      {isGroup && !message.fromMe && message.senderName && <p className="text-xs font-medium text-primary-strong">{message.senderName}</p>}
                      {message.deleted ? (
                        <p className="text-muted-foreground italic">This message was deleted.</p>
                      ) : (
                        <div className="flex flex-col gap-1.5">
                          {message.media && <Media message={message} />}
                          {message.body && <p className="break-words whitespace-pre-wrap">{message.body}</p>}
                        </div>
                      )}
                      <p suppressHydrationWarning className="mt-0.5 text-right text-[11px] text-muted-foreground">
                        {message.editedAt && !message.deleted && "Edited · "}
                        {formatTime(sent)}
                      </p>
                      {showSender && message.fromMe && message.sentBy && <p className="text-right text-[11px] text-muted-foreground">Sent by {message.sentBy}</p>}

                      {message.fromMe && !message.deleted && connected && (
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                variant="ghost"
                                size="icon-xs"
                                aria-label="Message actions"
                                className="absolute top-1 -left-7 text-muted-foreground opacity-0 group-hover/msg:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 max-sm:opacity-100"
                              />
                            }
                          >
                            <MoreHorizontalIcon />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-44">
                            {canEdit && (
                              <DropdownMenuItem
                                onClick={() => {
                                  if (Date.now() - sent.getTime() > WA_EDIT_WINDOW_MS) {
                                    toast.add({ type: "error", title: "Too late to edit", description: "WhatsApp only allows edits within 15 minutes of sending." })
                                    return
                                  }
                                  setEditing(message)
                                  setDraft(message.body ?? "")
                                  inputRef.current?.focus()
                                }}
                              >
                                <PencilIcon /> Edit
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                              variant="destructive"
                              onClick={() => {
                                if (!window.confirm("Delete this message for everyone? This can't be undone.")) return
                                startSending(async () => {
                                  const result = await deleteWhatsApp(message.id)
                                  if (!result.ok) toast.add({ type: "error", title: "Couldn't delete message", description: result.error })
                                })
                              }}
                            >
                              <Trash2Icon /> Delete for everyone
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </div>
                  </li>
                </React.Fragment>
              )
            })}
          </ol>
        )}
      </div>

      <div className="border-t border-border bg-background px-3 pt-2 pb-3 max-sm:px-2 max-sm:py-2">
        {!connected ? (
          <p className="rounded-lg border border-border bg-surface px-3 py-2 text-sm text-muted-foreground">
            WhatsApp isn&rsquo;t connected, so you can read stored messages but not send. Link it in Settings → WhatsApp.
          </p>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
            className="flex flex-col gap-1.5"
          >
            {editing && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <PencilIcon aria-hidden className="size-3.5" /> Editing message
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Cancel editing"
                  onClick={() => {
                    setEditing(null)
                    setDraft("")
                  }}
                >
                  <XIcon />
                </Button>
              </div>
            )}
            <div className="flex items-end gap-2">
              <Textarea
                ref={inputRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    submit()
                  }
                }}
                rows={1}
                maxLength={4096}
                placeholder="Message on WhatsApp"
                aria-label="Message"
                className="max-h-40 min-h-9 flex-1 resize-none"
              />
              <Button type="submit" size="icon" disabled={sending || !draft.trim()} aria-label={editing ? "Save edit" : "Send"}>
                <SendIcon />
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

export { WaThread }
