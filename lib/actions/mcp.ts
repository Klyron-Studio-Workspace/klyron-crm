"use server"

import { revalidatePath } from "next/cache"

import { logEvent, userActor } from "@/lib/audit"
import { requireUser } from "@/lib/auth/dal"
import { isTeamRole } from "@/lib/auth/permissions"
import { generateToken, hashToken } from "@/lib/auth/tokens"
import { db } from "@/lib/db"

const pagePath = (role: Parameters<typeof isTeamRole>[0]) => (isTeamRole(role) ? "/settings/mcp" : "/portal/ai")

/** Create or rotate the signed-in user's personal MCP token. The raw token is returned once. */
export async function generatePersonalMcpToken() {
  const user = await requireUser()
  const token = generateToken()
  await db.user.update({ where: { id: user.id }, data: { mcpTokenHash: hashToken(token), mcpTokenCreatedAt: new Date(), mcpTokenLastUsedAt: null } })
  await logEvent({ actor: userActor(user), action: "mcp.token.rotate", entity: { type: "user", id: user.id } })
  revalidatePath(pagePath(user.role))
  return { ok: true as const, token }
}

export async function revokePersonalMcpToken() {
  const user = await requireUser()
  await db.user.update({ where: { id: user.id }, data: { mcpTokenHash: null, mcpTokenCreatedAt: null, mcpTokenLastUsedAt: null } })
  await logEvent({ actor: userActor(user), action: "mcp.token.revoke", entity: { type: "user", id: user.id } })
  revalidatePath(pagePath(user.role))
  return { ok: true as const }
}
