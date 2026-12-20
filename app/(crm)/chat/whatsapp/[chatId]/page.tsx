import type { Metadata } from "next"
import { notFound } from "next/navigation"

import { WaConversation } from "@/components/whatsapp/wa-conversation"
import { requireTeamUser } from "@/lib/auth/dal"
import { isWaAiAllowed } from "@/lib/whatsapp/ai"
import { getWaState } from "@/lib/whatsapp/client"
import { getMessagesPage, requireChat, toChatDTO } from "@/lib/whatsapp/store"

export const metadata: Metadata = { title: "WhatsApp" }

export default async function WhatsAppChatPage({ params }: PageProps<"/chat/whatsapp/[chatId]">) {
  const user = await requireTeamUser()
  const chat = await requireChat(user, decodeURIComponent((await params).chatId)).catch(() => notFound())
  const [page, aiAllowed] = await Promise.all([getMessagesPage(chat.id), isWaAiAllowed()])
  return (
    <WaConversation
      key={chat.id}
      chat={toChatDTO(chat)}
      initialMessages={page.messages}
      initialHasMore={page.hasMore}
      initiallyConnected={getWaState(chat.accountId).status === "open"}
      aiAllowed={aiAllowed}
    />
  )
}
