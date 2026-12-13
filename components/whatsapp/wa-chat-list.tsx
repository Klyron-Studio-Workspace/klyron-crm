"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { SearchIcon, UsersIcon } from "lucide-react"

import { ChatSourceSwitch } from "@/components/chat/chat-source-switch"
import { useRealtime } from "@/components/realtime/realtime-provider"
import { Input } from "@/components/ui/input"
import { searchWhatsAppChats } from "@/lib/actions/whatsapp"
import { formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"
import { waChatHref, type WaChatDTO, type WaStateDTO } from "@/lib/whatsapp/types"

const STATUS_TEXT: Record<WaStateDTO["status"], string> = {
  open: "Connected",
  qr: "Waiting for QR scan in Settings",
  connecting: "Connecting…",
  off: "Not connected",
}

/**
 * WhatsApp conversations, newest first. Lives in the WhatsApp layout, so it keeps its
 * state while you move between chats. Live messages reorder it without a server round trip.
 */
function WaChatList({ initialChats, initialState }: { initialChats: WaChatDTO[]; initialState: WaStateDTO }) {
  const pathname = usePathname()
  const activeJid = pathname.startsWith("/chat/whatsapp/") ? decodeURIComponent(pathname.slice("/chat/whatsapp/".length)) : null
  const [chats, setChats] = React.useState(initialChats)
  const [state, setState] = React.useState(initialState)
  const [query, setQuery] = React.useState("")
  const queryRef = React.useRef("")
  const [searching, startSearch] = React.useTransition()

  // One request per pause in typing (and per burst of history sync), not per keystroke.
  const timer = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  const reload = React.useCallback((q: string, delay: number) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      startSearch(async () => {
        const result = await searchWhatsAppChats(q)
        if (queryRef.current === q) setChats(result)
      })
    }, delay)
  }, [])
  React.useEffect(() => () => clearTimeout(timer.current), [])

  useRealtime((event) => {
    if (event.type === "wa.state") setState(event.state)
    if (event.type === "wa.sync") reload(queryRef.current, 1500)
    if (event.type === "wa.message" && !queryRef.current) {
      const chat = event.chat.jid === activeJid ? { ...event.chat, unread: 0 } : event.chat
      setChats((prev) => [chat, ...prev.filter((c) => c.jid !== chat.jid)])
    }
  })

  return (
    <aside
      aria-label="WhatsApp chats"
      className={cn("min-h-0 flex-col border-r border-border bg-sidebar", activeJid ? "hidden md:flex" : "flex")}
    >
      <div className="flex flex-col gap-3 border-b border-border p-3">
        <ChatSourceSwitch />
        <div className="relative">
          <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              queryRef.current = e.target.value
              reload(e.target.value, 250)
            }}
            placeholder="Search name or number"
            aria-label="Search WhatsApp chats"
            className="pl-8"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          <span className={cn("mr-1.5 inline-block size-2 rounded-full", state.status === "open" ? "bg-success" : state.status === "off" ? "bg-muted-foreground" : "bg-warning")} />
          {STATUS_TEXT[state.status]}
          {state.status !== "open" && (
            <>
              {" · "}
              <Link href="/settings/whatsapp" className="link">
                Settings
              </Link>
            </>
          )}
        </p>
      </div>

      <ul aria-busy={searching} className="min-h-0 flex-1 overflow-y-auto py-1">
        {chats.length === 0 && (
          <li className="px-4 py-10 text-center text-sm text-muted-foreground">{query ? "No chats match." : "No WhatsApp chats yet."}</li>
        )}
        {chats.map((chat) => {
          const active = chat.jid === activeJid
          return (
            // content-visibility lets the browser skip laying out rows that are off screen.
            <li key={chat.jid} className="[contain-intrinsic-size:auto_60px] [content-visibility:auto]">
              <Link
                href={waChatHref(chat.jid)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "mx-1.5 flex items-start gap-3 rounded-md px-2.5 py-2 transition-colors duration-150 ease-out hover:bg-sidebar-accent",
                  active && "bg-sidebar-accent"
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    {chat.isGroup && <UsersIcon aria-label="Group" className="size-3.5 shrink-0 text-muted-foreground" />}
                    <span className={cn("truncate text-sm", chat.unread ? "font-semibold" : "font-medium")}>{chat.name}</span>
                    {chat.lastMessageAt && (
                      <span suppressHydrationWarning className="ml-auto shrink-0 text-xs text-muted-foreground">
                        {formatRelative(new Date(chat.lastMessageAt))}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <p className="truncate text-xs text-muted-foreground">{chat.lastPreview ?? ""}</p>
                    {chat.unread > 0 && !active && (
                      <span className="ml-auto shrink-0 rounded-full bg-primary px-1.5 text-[11px] font-medium text-primary-foreground">
                        {chat.unread > 99 ? "99+" : chat.unread}
                        <span className="sr-only"> unread</span>
                      </span>
                    )}
                  </div>
                </div>
              </Link>
            </li>
          )
        })}
        {!query && chats.length >= 100 && (
          <li className="px-4 py-3 text-center text-xs text-muted-foreground">Showing the 100 most recent chats. Search to find older ones.</li>
        )}
      </ul>
    </aside>
  )
}

export { WaChatList }
