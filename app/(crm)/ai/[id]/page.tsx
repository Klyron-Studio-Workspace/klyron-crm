import type { Metadata } from "next"
import { notFound } from "next/navigation"

import { AiWorkspace } from "@/components/ai/ai-workspace"
import { isAiConfigured, toAiMessageDTO } from "@/lib/ai/agent"
import { listAiConversations } from "@/lib/ai/queries"
import { requireTeamUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"

export const metadata: Metadata = { title: "AI" }

export default async function AiConversationPage({ params }: PageProps<"/ai/[id]">) {
  const user = await requireTeamUser()
  const { id } = await params
  const conversation = await db.aiConversation.findFirst({
    where: { id, userId: user.id },
    include: { messages: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 400 } },
  })
  if (!conversation) notFound()
  return (
    <AiWorkspace
      key={conversation.id}
      conversationId={conversation.id}
      initialMessages={conversation.messages.map(toAiMessageDTO)}
      conversations={await listAiConversations(user.id)}
      title={conversation.title}
      configured={isAiConfigured()}
    />
  )
}
