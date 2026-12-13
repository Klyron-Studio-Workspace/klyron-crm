import "server-only"

import { db } from "@/lib/db"
import type { AiConversationDTO } from "@/lib/ai/types"

/** Your most recent AI chats. */
export async function listAiConversations(userId: string): Promise<AiConversationDTO[]> {
  const rows = await db.aiConversation.findMany({ where: { userId }, orderBy: { updatedAt: "desc" }, take: 50, select: { id: true, title: true, updatedAt: true } })
  return rows.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt.toISOString() }))
}
