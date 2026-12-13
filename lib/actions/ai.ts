"use server"

import { revalidatePath } from "next/cache"

import { requireTeamUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"

/** Deletes one of your own AI chats. */
export async function deleteAiConversation(conversationId: string) {
  const user = await requireTeamUser()
  await db.aiConversation.deleteMany({ where: { id: conversationId, userId: user.id } })
  revalidatePath("/ai")
}
