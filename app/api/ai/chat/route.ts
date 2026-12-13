import { z } from "zod"

import { allowAiRequest } from "@/lib/ai/rate-limit"
import { declineOpenApprovals, isAiConfigured, resolveApproval, runAgent, toAiMessageDTO } from "@/lib/ai/agent"
import type { AiStreamEvent } from "@/lib/ai/types"
import { getCurrentUser } from "@/lib/auth/dal"
import { isTeamRole } from "@/lib/auth/permissions"
import { db } from "@/lib/db"
import { ToolError } from "@/lib/mcp/shared"

const bodySchema = z.union([
  z.object({ conversationId: z.string().max(40).nullable().optional(), message: z.string().trim().min(1).max(20_000) }),
  z.object({ conversationId: z.string().max(40), decision: z.object({ messageId: z.string().max(40), approve: z.boolean() }) }),
])

/**
 * The AI assistant. POST a question (or an Approve / Decline answer) and read back
 * newline-delimited JSON events while the assistant works. Acts as the signed-in person,
 * with their permissions, through the same server actions as the CRM's forms.
 */
export async function POST(request: Request) {
  const user = await getCurrentUser()
  if (!user || !isTeamRole(user.role)) return new Response("Unauthorized", { status: 401 })
  if (!isAiConfigured()) return Response.json({ error: "AI isn't set up on this server (GROQ_API_KEY is missing)." }, { status: 503 })

  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return Response.json({ error: "Invalid request." }, { status: 400 })
  const body = parsed.data
  if (!allowAiRequest(user.id, 12)) return Response.json({ error: "That's a lot of requests in a minute. Wait a moment and try again." }, { status: 429 })

  let conversationId = body.conversationId ?? null
  if (conversationId) {
    const owned = await db.aiConversation.findFirst({ where: { id: conversationId, userId: user.id }, select: { id: true } })
    if (!owned) return Response.json({ error: "Chat not found." }, { status: 404 })
  }

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: AiStreamEvent) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
        } catch {
          // The browser went away; the work still finishes and is saved.
        }
      }
      try {
        if ("message" in body) {
          if (!conversationId) {
            const created = await db.aiConversation.create({ data: { userId: user.id, title: body.message.replace(/\s+/g, " ").slice(0, 80) } })
            conversationId = created.id
            emit({ type: "conversation", id: created.id })
          } else {
            await declineOpenApprovals(conversationId)
          }
          const question = await db.aiMessage.create({ data: { conversationId, role: "USER", content: body.message } })
          emit({ type: "message", message: toAiMessageDTO(question) })
          await runAgent(user, conversationId, emit, request.signal)
        } else if (conversationId) {
          const allAnswered = await resolveApproval(user, conversationId, body.decision.messageId, body.decision.approve, emit)
          if (allAnswered) await runAgent(user, conversationId, emit, request.signal)
        }
        if (conversationId) await db.aiConversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } })
      } catch (error) {
        if (!request.signal.aborted) {
          if (!(error instanceof ToolError)) console.error("[ai] request failed:", error)
          emit({ type: "error", message: error instanceof ToolError ? error.message : "The AI service didn't respond. Try again in a moment." })
        }
      } finally {
        emit({ type: "done" })
        try {
          controller.close()
        } catch {
          // already closed
        }
      }
    },
  })

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
  })
}
