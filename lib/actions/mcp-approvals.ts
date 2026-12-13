"use server"

import { revalidatePath } from "next/cache"

import { requireTeamUser } from "@/lib/auth/dal"
import { answerRequest } from "@/lib/mcp/server"

export async function answerMcpRequest(requestId: string, approve: boolean): Promise<{ ok: boolean; error?: string }> {
  const user = await requireTeamUser()
  const result = await answerRequest(user, String(requestId), approve === true)
  revalidatePath("/approvals")
  return result
}
