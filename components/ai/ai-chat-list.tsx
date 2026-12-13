"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { HistoryIcon, PlusIcon, Trash2Icon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { deleteAiConversation } from "@/lib/actions/ai"
import type { AiConversationDTO } from "@/lib/ai/types"
import { formatRelative } from "@/lib/format"
import { cn } from "@/lib/utils"

/** Your saved AI chats, newest first. */
function AiChatList({ conversations }: { conversations: AiConversationDTO[] }) {
  const pathname = usePathname()
  const router = useRouter()
  const [pending, startTransition] = React.useTransition()

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-border p-3">
        <Button className="w-full justify-start" variant="outline" nativeButton={false} render={<Link href="/ai" />}>
          <PlusIcon /> New chat
        </Button>
      </div>
      <ul aria-busy={pending} className="min-h-0 flex-1 overflow-y-auto py-1">
        {conversations.length === 0 && <li className="px-4 py-8 text-center text-sm text-muted-foreground">No chats yet.</li>}
        {conversations.map((c) => {
          const href = `/ai/${c.id}`
          const active = pathname === href
          return (
            <li key={c.id} className="group/item relative">
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "mx-1.5 flex flex-col rounded-md px-2.5 py-2 pr-9 transition-colors duration-150 ease-out hover:bg-sidebar-accent",
                  active && "bg-sidebar-accent"
                )}
              >
                <span className="truncate text-sm font-medium">{c.title}</span>
                <span suppressHydrationWarning className="text-xs text-muted-foreground">
                  {formatRelative(new Date(c.updatedAt))}
                </span>
              </Link>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`Delete chat "${c.title}"`}
                className="absolute top-1/2 right-3 -translate-y-1/2 text-muted-foreground opacity-0 group-hover/item:opacity-100 focus-visible:opacity-100 max-md:opacity-100"
                onClick={() => {
                  if (!window.confirm("Delete this chat? This can't be undone.")) return
                  startTransition(async () => {
                    await deleteAiConversation(c.id)
                    if (active) router.push("/ai")
                  })
                }}
              >
                <Trash2Icon />
              </Button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** The chat list in a sheet, for phones. */
function AiMobileChatList({ conversations }: { conversations: AiConversationDTO[] }) {
  const [open, setOpen] = React.useState(false)
  const pathname = usePathname()
  const [lastPath, setLastPath] = React.useState(pathname)
  if (pathname !== lastPath) {
    setLastPath(pathname)
    setOpen(false)
  }
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger render={<Button variant="ghost" size="icon-sm" className="md:hidden" aria-label="Your AI chats" />}>
        <HistoryIcon />
      </SheetTrigger>
      <SheetContent side="left" className="w-80 p-0">
        <SheetTitle className="sr-only">Your AI chats</SheetTitle>
        <AiChatList conversations={conversations} />
      </SheetContent>
    </Sheet>
  )
}

export { AiChatList, AiMobileChatList }
