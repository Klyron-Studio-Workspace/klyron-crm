import "server-only"

import { z } from "zod"

import type { CurrentUser } from "@/lib/auth/dal"
import type { ModuleKey } from "@/lib/auth/permissions"
import { db } from "@/lib/db"
import type { NoteType } from "@/lib/generated/prisma/enums"

export type JsonSchema = Record<string, unknown>

/** One MCP tool. `access` is checked with the caller's role permissions before `run`. */
export type Tool = {
  name: string
  description: string
  inputSchema: JsonSchema
  access?: { module: ModuleKey; level: "READ" | "WRITE" }
  run: (user: CurrentUser, input: Record<string, unknown>) => Promise<unknown>
}

export const limit = (max = 100, fallback = 25) => z.number().int().min(1).max(max).default(fallback)
export const id = z.string().trim().min(1).max(40)
export const noteTypes = ["NOTE", "CALL", "MEETING", "EMAIL"] as const satisfies NoteType[]

export const schema = {
  object: (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required }),
  string: (description?: string, extra: JsonSchema = {}): JsonSchema => ({ type: "string", ...(description ? { description } : {}), ...extra }),
  limit: (max = 100): JsonSchema => ({ type: "number", minimum: 1, maximum: max }),
}

export class ToolError extends Error {}

/** Messages in a channel, oldest first, in a shape that reads well for an AI. */
export async function channelMessages(channelId: string, take: number, before?: Date) {
  const rows = await db.message.findMany({
    where: { channelId, deletedAt: null, ...(before ? { createdAt: { lt: before } } : {}) },
    orderBy: { createdAt: "desc" },
    take,
    select: {
      id: true, authorName: true, fromAi: true, body: true, createdAt: true, editedAt: true,
      author: { select: { role: true } },
      files: { select: { id: true, name: true, mimeType: true } },
      call: { select: { startedAt: true, endedAt: true } },
    },
  })
  return rows.reverse().map((m) => ({
    id: m.id,
    at: m.createdAt.toISOString(),
    from: m.fromAi ? "Klyron AI" : m.authorName,
    side: m.fromAi ? "ai" : m.author?.role === "CLIENT" ? "client" : "studio",
    body: m.body,
    edited: Boolean(m.editedAt),
    files: m.files,
    call: m.call ? { startedAt: m.call.startedAt.toISOString(), endedAt: m.call.endedAt?.toISOString() ?? null } : undefined,
  }))
}
