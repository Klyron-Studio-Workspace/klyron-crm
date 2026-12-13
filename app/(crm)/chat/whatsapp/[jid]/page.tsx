import type { Metadata } from "next"
import { notFound } from "next/navigation"

import { WaConversation } from "@/components/whatsapp/wa-conversation"
import { requireTeamUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { isWaAiAllowed } from "@/lib/whatsapp/ai"
import { getWaState } from "@/lib/whatsapp/client"
import { getMessagesPage, toChatDTO } from "@/lib/whatsapp/store"

export const metadata: Metadata = { title: "WhatsApp" }

export default async function WhatsAppChatPage({ params }: PageProps<"/chat/whatsapp/[jid]">) {
  const user = await requireTeamUser()
  if (user.role !== "OWNER") notFound()
  const jid = decodeURIComponent((await params).jid)
  const chat = await db.waChat.findUnique({ where: { jid } })
  if (!chat) notFound()
  const [page, aiAllowed] = await Promise.all([getMessagesPage(jid), isWaAiAllowed()])
  return (
    <WaConversation
      key={jid}
      chat={toChatDTO(chat)}
      initialMessages={page.messages}
      initialHasMore={page.hasMore}
      initiallyConnected={getWaState().status === "open"}
      aiAllowed={aiAllowed}
    />
  )
}
