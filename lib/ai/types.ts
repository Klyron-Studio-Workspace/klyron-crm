// Client-safe shapes for the AI assistant page.

export type AiMessageDTO = {
  id: string
  role: "USER" | "ASSISTANT" | "TOOL"
  content: string | null
  toolName: string | null
  toolLabel: string | null
  toolArgs: Record<string, unknown> | null
  approval: "PENDING" | "APPROVED" | "DECLINED" | null
  isError: boolean
  createdAt: string
}

export type AiConversationDTO = { id: string; title: string; updatedAt: string }

/** One line of the /api/ai/chat response stream (newline-delimited JSON). */
export type AiStreamEvent =
  | { type: "conversation"; id: string }
  | { type: "text"; delta: string }
  /** The model finished one step; following text belongs to a new reply bubble. */
  | { type: "step" }
  | { type: "tool.start"; callId: string; label: string }
  /** A saved row: the question, a tool result, or an approval card (new or answered). */
  | { type: "message"; message: AiMessageDTO }
  | { type: "error"; message: string }
  | { type: "done" }
