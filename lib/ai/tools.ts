import "server-only"

import { z } from "zod"

import { createClient, updateClient } from "@/lib/actions/clients"
import {
  deleteInvoice,
  deleteProposal,
  recordPayment,
  saveInvoice,
  saveProposal,
  sendInvoice,
  sendProposal,
  setProposalOutcome,
  voidInvoice,
} from "@/lib/actions/finance"
import { createLead, deleteLead } from "@/lib/actions/leads"
import type { FormState } from "@/lib/actions/state"
import { sendWhatsApp, sendWhatsAppVoice } from "@/lib/actions/whatsapp"
import { can, type CurrentUser } from "@/lib/auth/dal"
import { ensureClientChannel, findAccessibleChannel } from "@/lib/chat/access"
import { getChannelList } from "@/lib/chat/queries"
import { postMessage } from "@/lib/chat/send"
import { db } from "@/lib/db"
import { currencies, leadSources } from "@/lib/leads/constants"
import { getOrgSettings } from "@/lib/leads/queries"
import { whiteboardTools } from "@/lib/mcp/server"
import { id, limit, schema, ToolError, type JsonSchema, type Tool } from "@/lib/mcp/shared"
import { teamTools } from "@/lib/mcp/team"
import { toDateOnly } from "@/lib/format"
import { sendChatVoiceNote } from "@/lib/voice/send"
import { MAX_SPEECH_CHARS, VOICES, voiceIds, type VoiceId } from "@/lib/voice/tts"
import { chatTranscript, listChats, requireChat, waAccountsFor } from "@/lib/whatsapp/store"

/** A tool the assistant can call. `approval` tools wait for the person to press Approve. */
export type AiTool = Tool & { approval?: boolean; ownerOnly?: boolean; whatsapp?: boolean }

// ─── Calling the CRM's own form actions ─────────────────────────────────────
// The tools below reuse the same server actions as the CRM's forms, so permissions,
// validation and the audit log behave exactly as when a person uses the form.

export function formData(fields: Record<string, string | number | null | undefined>) {
  const data = new FormData()
  // Forms send every field, empty or not, and the schemas expect that.
  for (const [key, value] of Object.entries(fields)) data.set(key, value === undefined || value === null ? "" : String(value))
  return data
}

/** The page a successful save redirected to (Next.js throws a redirect "error" carrying it), or null. */
function redirectTarget(error: unknown) {
  const digest = (error as { digest?: unknown } | null)?.digest
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT;") ? digest.split(";").slice(2, -2).join(";") : null
}

/** Runs a form action and turns its outcome into a tool result. */
export async function submit(action: (prev: FormState, data: FormData) => Promise<FormState>, data: FormData) {
  let state: NonNullable<FormState>
  try {
    state = (await action(undefined as unknown as FormState, data)) ?? {}
  } catch (error) {
    const url = redirectTarget(error)
    if (url) return { ok: true, url, id: url.split("/").pop() }
    throw error
  }
  if (state.error) throw new ToolError(state.error)
  if (state.fieldErrors) {
    throw new ToolError(Object.entries(state.fieldErrors).map(([field, errors]) => `${field}: ${errors?.join(" ")}`).join("; "))
  }
  return { ok: true, message: state.message }
}

/** Runs a `{ ok, error }` action, following a redirect if it ends with one. */
export async function run(action: () => Promise<{ ok: boolean; error?: string; message?: string }>) {
  try {
    const result = await action()
    if (!result.ok) throw new ToolError(result.error ?? "That didn't work.")
    return { ok: true, message: result.message }
  } catch (error) {
    const url = redirectTarget(error)
    if (url) return { ok: true, url }
    throw error
  }
}

const today = () => toDateOnly(new Date())!
const day = z.iso.date()
const money = z.number().min(0).max(1e10)

const itemsSchema: JsonSchema = {
  type: "array",
  minItems: 1,
  maxItems: 100,
  items: schema.object({ description: schema.string(), quantity: { type: "number", exclusiveMinimum: 0 }, unitPrice: { type: "number", minimum: 0 } }, ["description", "quantity", "unitPrice"]),
}
const items = z.array(z.object({ description: z.string().trim().min(1).max(500), quantity: z.number().positive(), unitPrice: money })).min(1).max(100)
const currency = schema.string("3-letter code", { enum: currencies })
const voiceSchema = schema.string(`Voice. Defaults to the studio voice. ${voiceIds.map((v) => `${v} = ${VOICES[v]}`).join("; ")}`, { enum: voiceIds })
const speechSchema = schema.string(`What to say, written the way it should sound (no links, lists or emoji). Up to ${MAX_SPEECH_CHARS} characters.`, { maxLength: MAX_SPEECH_CHARS })
const voice = z.enum(voiceIds as [VoiceId, ...VoiceId[]]).optional()

// ─── New tools ──────────────────────────────────────────────────────────────

const extraTools: AiTool[] = [
  // Leads and clients
  {
    name: "create_lead",
    description: "Add a new lead to the pipeline. stage is a stage name (defaults to the first open stage).",
    access: { module: "leads", level: "WRITE" },
    inputSchema: schema.object({
      name: schema.string("Contact person"), company: schema.string(), email: schema.string(), phone: schema.string(), website: schema.string(),
      value: { type: "number", minimum: 0 }, currency, source: schema.string(undefined, { enum: leadSources }), stage: schema.string("Stage name"),
    }, ["name"]),
    run: async (_user, input) => {
      const v = z.object({
        name: z.string(), company: z.string().default(""), email: z.string().default(""), phone: z.string().default(""), website: z.string().default(""),
        value: money.default(0), currency: z.enum(currencies).optional(), source: z.enum(leadSources).default("MANUAL"), stage: z.string().optional(),
      }).parse(input)
      const stage = v.stage
        ? await db.pipelineStage.findFirst({ where: { name: v.stage } })
        : await db.pipelineStage.findFirst({ where: { kind: "OPEN" }, orderBy: { position: "asc" } })
      if (!stage) throw new ToolError(`No stage called "${v.stage}".`)
      const org = await getOrgSettings()
      return submit(createLead, formData({ ...v, stage: undefined, stageId: stage.id, currency: v.currency ?? org.defaultCurrency, ownerId: "none" }))
    },
  },
  {
    name: "create_client",
    description: "Add a client (a company you work with).",
    access: { module: "clients", level: "WRITE" },
    inputSchema: schema.object({ name: schema.string("Company or client name"), contactName: schema.string(), email: schema.string(), phone: schema.string(), website: schema.string(), notes: schema.string() }, ["name"]),
    run: async (_user, input) => {
      const v = z.object({ name: z.string(), contactName: z.string().default(""), email: z.string().default(""), phone: z.string().default(""), website: z.string().default(""), notes: z.string().default("") }).parse(input)
      return submit(createClient, formData({ ...v, ownerId: "none" }))
    },
  },
  {
    name: "update_client",
    description: "Change a client's details. Only the fields you pass change; the rest stay as they are.",
    access: { module: "clients", level: "WRITE" },
    inputSchema: schema.object({ clientId: schema.string(), name: schema.string(), contactName: schema.string(), email: schema.string(), phone: schema.string(), website: schema.string(), notes: schema.string() }, ["clientId"]),
    run: async (_user, input) => {
      const v = z.object({ clientId: id, name: z.string().optional(), contactName: z.string().optional(), email: z.string().optional(), phone: z.string().optional(), website: z.string().optional(), notes: z.string().optional() }).parse(input)
      const existing = await db.client.findUnique({ where: { id: v.clientId } })
      if (!existing) throw new ToolError("Client not found.")
      // The form replaces every field, so start from what's saved.
      const merged = { name: existing.name, contactName: existing.contactName, email: existing.email, phone: existing.phone, website: existing.website, notes: existing.notes, ownerId: existing.ownerId ?? "none" }
      return submit(updateClient, formData({ ...merged, ...v, clientId: v.clientId }))
    },
  },
  {
    name: "delete_lead",
    description: "Permanently delete a lead and its notes and follow-ups.",
    access: { module: "leads", level: "WRITE" },
    approval: true,
    inputSchema: schema.object({ leadId: schema.string() }, ["leadId"]),
    run: async (_user, input) => run(() => deleteLead(z.object({ leadId: id }).parse(input).leadId)),
  },

  // Proposals and invoices
  {
    name: "list_proposals",
    description: "Recent proposals, optionally for one client or lead.",
    access: { module: "finance", level: "READ" },
    inputSchema: schema.object({ clientId: schema.string(), leadId: schema.string(), limit: schema.limit() }),
    run: async (_user, input) => {
      const v = z.object({ clientId: id.optional(), leadId: id.optional(), limit: limit() }).parse(input)
      const rows = await db.proposal.findMany({
        where: { clientId: v.clientId, leadId: v.leadId },
        select: { id: true, number: true, title: true, status: true, currency: true, total: true, validUntil: true, client: { select: { name: true } }, lead: { select: { name: true, company: true } } },
        orderBy: { createdAt: "desc" },
        take: v.limit,
      })
      return rows.map((r) => ({ ...r, total: Number(r.total), url: `/finance/proposals/${r.id}` }))
    },
  },
  {
    name: "create_proposal",
    description: "Create a draft proposal for a client or a lead (pass clientId or leadId). It stays a draft until sent.",
    access: { module: "finance", level: "WRITE" },
    inputSchema: schema.object({
      clientId: schema.string(), leadId: schema.string(), title: schema.string(), currency, items: itemsSchema,
      introduction: schema.string(), terms: schema.string(), validUntil: schema.string("YYYY-MM-DD", { format: "date" }),
      discount: { type: "number", minimum: 0 }, taxRate: { type: "number", minimum: 0, maximum: 100 },
    }, ["title", "items"]),
    run: async (_user, input) => {
      const v = z.object({
        clientId: id.optional(), leadId: id.optional(), title: z.string(), currency: z.enum(currencies).optional(), items,
        introduction: z.string().optional(), terms: z.string().optional(), validUntil: day.optional(), discount: money.default(0), taxRate: z.number().min(0).max(100).optional(),
      }).parse(input)
      if (!v.clientId === !v.leadId) throw new ToolError("Pass either clientId or leadId.")
      const org = await getOrgSettings()
      return submit(saveProposal, formData({
        recipient: v.clientId ? `client:${v.clientId}` : `lead:${v.leadId}`,
        title: v.title, currency: v.currency ?? org.defaultCurrency, issueDate: today(), validUntil: v.validUntil ?? "",
        introduction: v.introduction ?? "", terms: v.terms ?? "", discount: v.discount, taxRate: v.taxRate ?? Number(org.defaultTaxRate),
        items: JSON.stringify(v.items),
      }))
    },
  },
  {
    name: "create_invoice",
    description: "Create a draft invoice for a client. dueDate defaults to the studio's payment terms.",
    access: { module: "finance", level: "WRITE" },
    inputSchema: schema.object({
      clientId: schema.string(), projectId: schema.string(), currency, items: itemsSchema, notes: schema.string(),
      dueDate: schema.string("YYYY-MM-DD", { format: "date" }), discount: { type: "number", minimum: 0 }, taxRate: { type: "number", minimum: 0, maximum: 100 },
    }, ["clientId", "items"]),
    run: async (_user, input) => {
      const v = z.object({
        clientId: id, projectId: id.optional(), currency: z.enum(currencies).optional(), items, notes: z.string().optional(),
        dueDate: day.optional(), discount: money.default(0), taxRate: z.number().min(0).max(100).optional(),
      }).parse(input)
      const org = await getOrgSettings()
      const due = v.dueDate ?? toDateOnly(new Date(Date.now() + org.paymentTermsDays * 86_400_000))!
      return submit(saveInvoice, formData({
        clientId: v.clientId, projectId: v.projectId ?? "none", currency: v.currency ?? org.defaultCurrency, issueDate: today(), dueDate: due,
        notes: v.notes ?? "", discount: v.discount, taxRate: v.taxRate ?? Number(org.defaultTaxRate), items: JSON.stringify(v.items),
      }))
    },
  },
  {
    name: "send_proposal",
    description: "Mark a proposal as sent. With email: true the client or lead gets an email with a link to view and accept it.",
    access: { module: "finance", level: "WRITE" },
    inputSchema: schema.object({ proposalId: schema.string(), email: { type: "boolean" } }, ["proposalId"]),
    run: async (_user, input) => {
      const v = z.object({ proposalId: id, email: z.boolean().default(true) }).parse(input)
      return run(() => sendProposal(v.proposalId, { email: v.email }))
    },
  },
  {
    name: "send_invoice",
    description: "Mark an invoice as sent. With email: true the client gets an email with a link to it.",
    access: { module: "finance", level: "WRITE" },
    inputSchema: schema.object({ invoiceId: schema.string(), email: { type: "boolean" } }, ["invoiceId"]),
    run: async (_user, input) => {
      const v = z.object({ invoiceId: id, email: z.boolean().default(true) }).parse(input)
      return run(() => sendInvoice(v.invoiceId, { email: v.email }))
    },
  },
  {
    name: "record_payment",
    description: "Record money received against an invoice.",
    access: { module: "finance", level: "WRITE" },
    approval: true,
    inputSchema: schema.object({
      invoiceId: schema.string(), amount: { type: "number", exclusiveMinimum: 0 }, paidOn: schema.string("YYYY-MM-DD", { format: "date" }),
      method: schema.string(undefined, { enum: ["BANK_TRANSFER", "CARD", "CASH", "CHEQUE", "ONLINE", "OTHER"] }), reference: schema.string(), note: schema.string(),
    }, ["invoiceId", "amount", "method"]),
    run: async (_user, input) => {
      const v = z.object({ invoiceId: id, amount: z.number().positive(), paidOn: day.optional(), method: z.string(), reference: z.string().optional(), note: z.string().optional() }).parse(input)
      return submit(recordPayment, formData({ ...v, paidOn: v.paidOn ?? today(), reference: v.reference ?? "", note: v.note ?? "" }))
    },
  },
  {
    name: "void_invoice",
    description: "Void an invoice (it stays on record but is no longer owed).",
    access: { module: "finance", level: "WRITE" },
    approval: true,
    inputSchema: schema.object({ invoiceId: schema.string() }, ["invoiceId"]),
    run: async (_user, input) => run(() => voidInvoice(z.object({ invoiceId: id }).parse(input).invoiceId)),
  },
  {
    name: "set_proposal_outcome",
    description: "Mark a sent proposal as accepted or declined.",
    access: { module: "finance", level: "WRITE" },
    approval: true,
    inputSchema: schema.object({ proposalId: schema.string(), outcome: schema.string(undefined, { enum: ["ACCEPTED", "DECLINED"] }) }, ["proposalId", "outcome"]),
    run: async (_user, input) => {
      const v = z.object({ proposalId: id, outcome: z.enum(["ACCEPTED", "DECLINED"]) }).parse(input)
      return run(() => setProposalOutcome(v.proposalId, v.outcome))
    },
  },
  {
    name: "delete_proposal",
    description: "Permanently delete a proposal.",
    access: { module: "finance", level: "WRITE" },
    approval: true,
    inputSchema: schema.object({ proposalId: schema.string() }, ["proposalId"]),
    run: async (_user, input) => run(() => deleteProposal(z.object({ proposalId: id }).parse(input).proposalId)),
  },
  {
    name: "delete_invoice",
    description: "Permanently delete an invoice.",
    access: { module: "finance", level: "WRITE" },
    approval: true,
    inputSchema: schema.object({ invoiceId: schema.string() }, ["invoiceId"]),
    run: async (_user, input) => run(() => deleteInvoice(z.object({ invoiceId: id }).parse(input).invoiceId)),
  },

  // CRM chat (team channels, groups, direct messages, client portal chats)
  {
    name: "list_chat_conversations",
    description: "CRM chat conversations you can see (team channels, groups, direct messages, client chats) with their IDs and unread counts.",
    access: { module: "chat", level: "READ" },
    inputSchema: schema.object({}),
    run: async (user) => (await getChannelList(user)).map((c) => ({ channelId: c.id, kind: c.kind, title: c.title, clientId: c.clientId, unread: c.unread, lastMessage: c.lastMessage })),
  },
  {
    name: "send_chat_message",
    description: "Post a text message in a CRM chat conversation, as you. Pass channelId (from list_chat_conversations) or clientId for that client's portal chat (the client sees it).",
    access: { module: "chat", level: "WRITE" },
    inputSchema: schema.object({ channelId: schema.string(), clientId: schema.string(), body: schema.string(undefined, { maxLength: 10_000 }) }, ["body"]),
    run: async (user, input) => {
      const v = z.object({ channelId: id.optional(), clientId: id.optional(), body: z.string().trim().min(1).max(10_000) }).parse(input)
      const channelId = v.channelId ?? (v.clientId ? (await ensureClientChannel(v.clientId)).id : null)
      if (!channelId || !(await findAccessibleChannel(user, channelId))) throw new ToolError("Conversation not found.")
      const result = await postMessage(user, { channelId, body: v.body, fileIds: [] })
      if (!result.ok) throw new ToolError(result.error)
      return { sent: true, url: `/chat/${channelId}` }
    },
  },
  {
    name: "send_chat_voice_message",
    description: "Speak text with the CRM's own voice model and post it as a voice message in a CRM chat, as you. Pass channelId or clientId. Takes a few seconds per sentence.",
    access: { module: "chat", level: "WRITE" },
    inputSchema: schema.object({ channelId: schema.string(), clientId: schema.string(), text: speechSchema, voice: voiceSchema }, ["text"]),
    run: async (user, input) => {
      const v = z.object({ channelId: id.optional(), clientId: id.optional(), text: z.string().trim().min(1).max(MAX_SPEECH_CHARS), voice }).parse(input)
      if (!v.channelId && !v.clientId) throw new ToolError("Pass channelId or clientId.")
      const result = await sendChatVoiceNote(user, v, v.text, v.voice)
      if (!result.ok) throw new ToolError(result.error)
      return { sent: true, seconds: result.seconds, url: `/chat/${result.channelId}` }
    },
  },

  // WhatsApp (any team user, only when "AI access to WhatsApp" is on, and only in accounts they may use)
  {
    name: "whatsapp_search_chats",
    description: "Find WhatsApp chats by contact name or phone number, newest first, in the company WhatsApp and your personal WhatsApp. Empty query lists recent chats. `account` limits it to one.",
    whatsapp: true,
    inputSchema: schema.object({ query: schema.string(), account: { type: "string", enum: ["company", "personal"] } }),
    run: async (user, input) => {
      const v = z.object({ query: z.string().max(100).default(""), account: z.enum(["company", "personal"]).optional() }).parse(input)
      const accounts = (await waAccountsFor(user)).filter((a) => !v.account || (a.kind === "COMPANY" ? "company" : "personal") === v.account)
      const chats = (await Promise.all(accounts.map(async (a) => (await listChats(a.id, v.query, 25)).map((c) => ({ ...c, account: a.kind === "COMPANY" ? "company" : "personal" })))))
        .flat()
        .sort((x, y) => (y.lastMessageAt ? new Date(y.lastMessageAt).getTime() : 0) - (x.lastMessageAt ? new Date(x.lastMessageAt).getTime() : 0))
        .slice(0, 25)
      return chats.map((c) => ({ id: c.id, account: c.account, name: c.name, phone: c.phone, isGroup: c.isGroup, unread: c.unread, lastMessageAt: c.lastMessageAt, lastPreview: c.lastPreview }))
    },
  },
  {
    name: "whatsapp_read_chat",
    description: "Read the latest messages of a WhatsApp chat (by chatId from whatsapp_search_chats), oldest first.",
    whatsapp: true,
    inputSchema: schema.object({ chatId: schema.string(), limit: schema.limit(200) }, ["chatId"]),
    run: async (user, input) => {
      const v = z.object({ chatId: z.string().max(100), limit: limit(200, 60) }).parse(input)
      const chat = await requireChat(user, v.chatId).catch(() => null)
      if (!chat) throw new ToolError("WhatsApp chat not found.")
      return chatTranscript(chat.id, v.limit)
    },
  },
  {
    name: "whatsapp_send",
    description: "Send a WhatsApp text message in a chat (by chatId), from the account that chat belongs to.",
    whatsapp: true,
    inputSchema: schema.object({ chatId: schema.string(), text: schema.string(undefined, { maxLength: 4096 }) }, ["chatId", "text"]),
    run: async (_user, input) => {
      const v = z.object({ chatId: z.string().max(100), text: z.string().min(1).max(4096) }).parse(input)
      return run(() => sendWhatsApp(v.chatId, v.text))
    },
  },
  {
    name: "whatsapp_send_voice",
    description: "Speak text with the CRM's own voice model and send it as a WhatsApp voice note in a chat (by chatId), from the account that chat belongs to. Takes a few seconds per sentence.",
    whatsapp: true,
    inputSchema: schema.object({ chatId: schema.string(), text: speechSchema, voice: voiceSchema }, ["chatId", "text"]),
    run: async (_user, input) => {
      const v = z.object({ chatId: z.string().max(100), text: z.string().trim().min(1).max(MAX_SPEECH_CHARS), voice }).parse(input)
      const result = await sendWhatsAppVoice(v.chatId, v.text, v.voice)
      if (!result.ok) throw new ToolError(result.error)
      return { sent: true, seconds: result.seconds }
    },
  },
]

/** Every tool this person may use, given their role, permissions and the WhatsApp AI setting. */
export const aiToolsFor = (user: CurrentUser) => allowedTools(user, [...teamTools, ...whiteboardTools, ...extraTools])

/** The assistant's tools that MCP offers too. Finance is left out on purpose: no AI outside the CRM changes money. */
const sharedWithMcp = new Set([
  "create_lead", "delete_lead", "create_client", "update_client", "list_chat_conversations", "send_chat_message", "send_chat_voice_message",
  "whatsapp_search_chats", "whatsapp_read_chat", "whatsapp_send", "whatsapp_send_voice",
])
export const mcpSharedTools = () => extraTools.filter((tool) => sharedWithMcp.has(tool.name))

export async function allowedTools(user: CurrentUser, all: AiTool[]): Promise<AiTool[]> {
  const whatsappOn = user.role !== "CLIENT" && (await getOrgSettings()).whatsappAiContext
  const allowed = await Promise.all(
    all.map(async (tool) => {
      if (tool.ownerOnly && user.role !== "OWNER") return false
      if (tool.whatsapp && !whatsappOn) return false
      return tool.access ? can(user, tool.access.module, tool.access.level) : true
    })
  )
  return all.filter((_, i) => allowed[i])
}

/** "update_project_task" → "Update project task". */
export const toolLabel = (name: string) => name.charAt(0).toUpperCase() + name.slice(1).replace(/_/g, " ")
