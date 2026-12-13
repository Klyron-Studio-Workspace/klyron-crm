import type { Metadata } from "next"

import { AiWorkspace } from "@/components/ai/ai-workspace"
import { isAiConfigured } from "@/lib/ai/agent"
import { listAiConversations } from "@/lib/ai/queries"
import { requireTeamUser } from "@/lib/auth/dal"

export const metadata: Metadata = { title: "AI" }

export default async function AiPage() {
  const user = await requireTeamUser()
  return <AiWorkspace conversationId={null} initialMessages={[]} conversations={await listAiConversations(user.id)} title="New chat" configured={isAiConfigured()} />
}
