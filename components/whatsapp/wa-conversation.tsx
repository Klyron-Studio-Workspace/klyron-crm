"use client"

import * as React from "react"
import Link from "next/link"
import { ArrowLeftIcon, SparklesIcon, UserIcon, UsersIcon } from "lucide-react"

import { WaThread } from "@/components/whatsapp/wa-thread"
import { useRealtime } from "@/components/realtime/realtime-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useToast } from "@/components/ui/toast"
import { askAiAboutWhatsApp } from "@/lib/actions/whatsapp"
import { COMPANY_ACCOUNT_ID } from "@/lib/whatsapp/access"
import type { WaChatDTO, WaMessageDTO } from "@/lib/whatsapp/types"

type WaConversationProps = {
  chat: WaChatDTO
  initialMessages: WaMessageDTO[]
  initialHasMore: boolean
  initiallyConnected: boolean
  aiAllowed: boolean
}

function WaConversation({ chat, initialMessages, initialHasMore, initiallyConnected, aiAllowed }: WaConversationProps) {
  const toast = useToast()
  const [connected, setConnected] = React.useState(initiallyConnected)
  const [summary, setSummary] = React.useState<string | null>(null)
  const [draftRequest, setDraftRequest] = React.useState<{ text: string; at: number } | null>(null)
  const [asking, startAsking] = React.useTransition()

  useRealtime((event) => {
    if (event.type === "wa.state" && event.accountId === chat.accountId) setConnected(event.state.status === "open")
  })

  function ask(mode: "summary" | "reply") {
    startAsking(async () => {
      const result = await askAiAboutWhatsApp(chat.id, mode)
      if (!result.ok) toast.add({ type: "error", title: "AI couldn't help with this chat", description: result.error })
      else if (mode === "summary") setSummary(result.text)
      else setDraftRequest({ text: result.text, at: Date.now() })
    })
  }

  const Icon = chat.isGroup ? UsersIcon : UserIcon

  return (
    <section aria-label={chat.name} className="flex min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
        <Button variant="ghost" size="icon-sm" className="-ml-2 md:hidden" aria-label="All WhatsApp chats" nativeButton={false} render={<Link href="/chat/whatsapp" />}>
          <ArrowLeftIcon />
        </Button>
        <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="truncate text-sm font-semibold">{chat.name}</h2>
        {chat.phone && chat.name !== `+${chat.phone}` && <span className="hidden truncate text-xs text-muted-foreground sm:inline">· +{chat.phone}</span>}
        {aiAllowed && (
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Button variant="ghost" size="sm" disabled={asking} onClick={() => ask("summary")}>
              <SparklesIcon /> <span className="max-sm:sr-only">Summarise</span>
            </Button>
            <Button variant="ghost" size="sm" disabled={asking} onClick={() => ask("reply")}>
              Draft reply
            </Button>
          </div>
        )}
      </header>

      <WaThread
        key={chat.id}
        chatId={chat.id}
        accountId={chat.accountId}
        isGroup={chat.isGroup}
        showSender={chat.accountId === COMPANY_ACCOUNT_ID}
        initialMessages={initialMessages}
        initialHasMore={initialHasMore}
        connected={connected}
        draftRequest={draftRequest}
      />

      <Dialog open={summary !== null} onOpenChange={(open) => !open && setSummary(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Chat summary</DialogTitle>
            <DialogDescription>{chat.name}, written by AI from the latest messages. Check it before relying on it.</DialogDescription>
          </DialogHeader>
          <p className="text-sm whitespace-pre-wrap">{summary}</p>
        </DialogContent>
      </Dialog>
    </section>
  )
}

export { WaConversation }
