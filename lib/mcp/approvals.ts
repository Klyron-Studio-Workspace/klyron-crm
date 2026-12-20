import "server-only"

import { z } from "zod"

import type { CurrentUser } from "@/lib/auth/dal"
import { findAccessibleChannel } from "@/lib/chat/access"
import { db } from "@/lib/db"
import { canDeleteFile, teamCanSeeClient } from "@/lib/files/access"
import type { Prisma } from "@/lib/generated/prisma/client"
import { emailsOf, getFoundLead, getSender } from "@/lib/lead-finder/leads"
import { leadScope } from "@/lib/leads/queries"
import { id, ToolError } from "@/lib/mcp/shared"
import { notify } from "@/lib/notifications"
import { projectScope } from "@/lib/projects/queries"
import { appUrl } from "@/lib/request"
import { requireChat, toChatDTO } from "@/lib/whatsapp/store"

/**
 * Which MCP tools wait for the user's OK. A rule returns null when this input may run straight
 * away, or a title for the Approvals page. The title comes from the CRM's own records, so the
 * person sees what will really happen, not what the assistant says. `input` replaces the saved
 * input, to pin down text that could otherwise change before they approve.
 *
 * Held: everything that deletes, reaches someone outside the team, or can't be taken back.
 */
type Held = { title: string; input?: Record<string, unknown> }
type Rule = (user: CurrentUser, input: Record<string, unknown>) => Promise<Held | null>

const get = (input: Record<string, unknown>, key: string) => id.parse(input[key], { error: () => `${key} is missing` })
const found = <T>(row: T | null | undefined, what: string): T => {
  if (!row) throw new ToolError(`${what} not found.`)
  return row
}
const short = (text: string, max = 80) => (text.length > max ? `${text.slice(0, max)}…` : text)
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

const lead = async (user: CurrentUser, leadId: string) => found(await db.lead.findFirst({ where: { AND: [await leadScope(user), { id: leadId }] } }), "Lead")
const project = async (user: CurrentUser, projectId: string) => found(await db.project.findFirst({ where: { AND: [await projectScope(user), { id: projectId }] } }), "Project")
const client = async (user: CurrentUser, clientId: string) => found((await teamCanSeeClient(user, clientId)) ? await db.client.findUnique({ where: { id: clientId } }) : null, "Client")
const leadName = (l: { name: string; company: string | null }) => (l.company ? `${l.name} (${l.company})` : l.name)
const foundLead = async (input: Record<string, unknown>) => found(await getFoundLead(get(input, "foundLeadId")), "Found lead")

/** The client a chat tool would reach, or null for a chat inside the team. */
async function clientOfChat(user: CurrentUser, input: Record<string, unknown>) {
  if (input.clientId) return (await client(user, get(input, "clientId"))).name
  const channel = found(await findAccessibleChannel(user, get(input, "channelId")), "Conversation")
  return channel.kind === "CLIENT" ? (channel.client?.name ?? "a client") : null
}
const toClient = (what: string): Rule => async (user, input) => {
  const name = await clientOfChat(user, input)
  return name ? { title: `${what} ${name}` } : null
}
const ownMessage = async (user: CurrentUser, input: Record<string, unknown>) => {
  const message = found(await db.message.findUnique({ where: { id: get(input, "messageId") } }), "Message")
  found(await findAccessibleChannel(user, message.channelId), "Message")
  return message
}
/** Names the account. Approving re-runs the send as the same user, and the send checks access again. */
const whatsApp = (what: string): Rule => async (user, input) => {
  const chat = found(await requireChat(user, z.string().min(1).max(100).parse(input.chatId)).catch(() => null), "WhatsApp chat")
  return { title: `${what} ${toChatDTO(chat).name} on ${chat.account.kind === "COMPANY" ? "company" : "your personal"} WhatsApp` }
}

const rules: Record<string, Rule> = {
  // Leads, clients and projects
  delete_lead: async (user, input) => ({ title: `Delete the lead ${leadName(await lead(user, get(input, "leadId")))}, with all its notes and follow-ups` }),
  delete_lead_note: async (user, input) => {
    const note = found(await db.leadNote.findUnique({ where: { id: get(input, "noteId") } }), "Note")
    return { title: `Delete a note on ${leadName(await lead(user, note.leadId))}: “${short(note.body)}”` }
  },
  delete_follow_up: async (user, input) => {
    const reminder = found(await db.reminder.findUnique({ where: { id: get(input, "followUpId") } }), "Follow-up")
    return { title: `Delete a follow-up on ${leadName(await lead(user, reminder.leadId))}: “${short(reminder.note)}”` }
  },
  delete_client: async (user, input) => {
    const c = await client(user, get(input, "clientId"))
    const [logins, files] = await Promise.all([db.user.count({ where: { clientId: c.id } }), db.storedFile.count({ where: { clientId: c.id } })])
    return { title: `Delete the client ${c.name}, with its chat, ${plural(files, "file")} and ${plural(logins, "portal login")}` }
  },
  update_client: async (user, input) => {
    const c = await client(user, get(input, "clientId"))
    return typeof input.notes === "string" && c.notes && input.notes.trim() !== c.notes ? { title: `Overwrite the internal notes on ${c.name}. The old notes are lost` } : null
  },
  update_client_notes: async (user, input) => {
    const c = await client(user, get(input, "clientId"))
    return input.mode === "replace" && c.notes ? { title: `Overwrite the internal notes on ${c.name}. The old notes are lost` } : null
  },
  delete_project: async (user, input) => {
    const p = await project(user, get(input, "projectId"))
    const tasks = await db.task.count({ where: { projectId: p.id } })
    return { title: `Delete the project ${p.name}, with its milestones and ${plural(tasks, "task")}` }
  },
  delete_milestone: async (user, input) => {
    const m = found(await db.milestone.findUnique({ where: { id: get(input, "milestoneId") } }), "Milestone")
    return { title: `Delete the milestone “${m.name}” from ${(await project(user, m.projectId)).name}` }
  },
  delete_task: async (user, input) => {
    const t = found(await db.task.findUnique({ where: { id: get(input, "taskId") } }), "Task")
    return { title: `Delete the task “${t.title}” from ${(await project(user, t.projectId)).name}` }
  },

  // Chat and calls
  send_client_message: toClient("Send a portal message to"),
  send_chat_message: toClient("Send a portal message to"),
  send_chat_voice_message: toClient("Send a voice message to"),
  start_call: toClient("Start a call with the client"),
  edit_chat_message: async (user, input) => {
    const message = await ownMessage(user, input)
    const name = await clientOfChat(user, { channelId: message.channelId })
    return name ? { title: `Change a message ${name} can see. It now says: “${short(message.body, 200)}”` } : null
  },
  delete_chat_message: async (user, input) => {
    const message = await ownMessage(user, input)
    return { title: `Delete a chat message by ${message.authorName}: “${short(message.body, 200)}”` }
  },
  delete_chat_group: async (user, input) => {
    const channel = found(await findAccessibleChannel(user, get(input, "channelId")), "Group")
    return { title: `Delete the chat group ${channel.name ?? ""}, with all its messages and files` }
  },
  remove_chat_group_member: async (user, input) => {
    const channel = found(await findAccessibleChannel(user, get(input, "channelId")), "Group")
    const member = found(await db.user.findUnique({ where: { id: get(input, "userId") }, select: { name: true } }), "Person")
    return { title: `Remove ${member.name} from the chat group ${channel.name ?? ""}` }
  },

  // Email and WhatsApp
  send_email: async (_user, input) => {
    const v = z.object({ to: z.array(z.email()).min(1).max(20), cc: z.array(z.email()).max(20).default([]), subject: z.string().trim().min(1).max(255), body: z.string().trim().min(1).max(50_000) }).parse(input)
    return { title: `Send an email to ${short([...v.to, ...v.cc].join(", "), 400)}` }
  },
  whatsapp_send: whatsApp("Send a message to"),
  whatsapp_send_voice: whatsApp("Send a voice note to"),

  // Files and whiteboards
  create_file: async (user, input) => (input.shareWithClient ? { title: `Share a new file with ${(await client(user, get(input, "clientId"))).name}: ${short(String(input.name))}` } : null),
  delete_file: async (user, input) => {
    const file = found(await db.storedFile.findUnique({ where: { id: get(input, "fileId") } }), "File")
    if (!(await canDeleteFile(user, file))) throw new ToolError("File not found, or you can't delete it.")
    return { title: `Delete the file ${file.name}` }
  },
  delete_whiteboard: async (_user, input) => {
    const board = found(await db.whiteboard.findUnique({ where: { id: get(input, "boardId") }, select: { name: true } }), "Whiteboard")
    return { title: `Delete the whiteboard ${board.name}, with its history and comments` }
  },

  // Lead finder. Approving runs straight away; emailing, blocking and deleting wait. The email's exact text and address are saved with the request, and the tool refuses if they changed.
  email_found_lead: async (user, input) => {
    const l = await foundLead(input)
    const sender = await getSender(user.name, l)
    const to = emailsOf(l)[0]
    if (l.kind !== "SHOP" || !["ASSESSED", "APPROVED"].includes(l.stage) || !l.subject || !l.body || !to) throw new ToolError("Only shops with an email address and a draft that hasn't been sent can be emailed.")
    if (!sender.canSend || !sender.footer) throw new ToolError("Outreach email isn't set up yet. The user needs to add the studio's postal address in Settings → Billing.")
    return { title: `Approve and email the draft to ${l.name} at ${to}`, input: { foundLeadId: l.id, to, subject: l.subject, body: l.body, footer: sender.footer } }
  },
  never_contact_found_lead: async (_user, input) => ({ title: `Never contact ${(await foundLead(input)).name} again. This can't be undone` }),
  move_found_lead: async (_user, input) => (input.to === "never" ? { title: `Never contact ${(await foundLead(input)).name} again. This can't be undone` } : null),
  delete_found_lead: async (_user, input) => ({ title: `Delete ${(await foundLead(input)).name} from the lead finder. A later search may find it again` }),
}

/** Null when the tool may run now. A delete or send tool without a rule is held too, so a new one can't slip past. */
export async function heldAction(user: CurrentUser, tool: string, input: Record<string, unknown>): Promise<Held | null> {
  const rule = rules[tool]
  if (rule) return rule(user, input)
  return /delete|remove|send|email_/.test(tool) ? { title: `Run ${tool.replaceAll("_", " ")}` } : null
}

/** Requests nobody answered stop being approvable, so an old one can't be pressed by accident. */
const EXPIRES_MS = 7 * 864e5
const MAX_OPEN = 50
const openWhere = (userId: string): Prisma.McpRequestWhereInput => ({ userId, status: "PENDING", createdAt: { gte: new Date(Date.now() - EXPIRES_MS) } })

export async function requestApproval(user: CurrentUser, tool: string, held: Held, input: Record<string, unknown>) {
  const open = await db.mcpRequest.findMany({ where: openWhere(user.id), select: { id: true, tool: true, title: true, input: true } })
  const saved = (held.input ?? input) as Prisma.InputJsonObject
  const title = held.title.slice(0, 500)
  const same = open.find((r) => r.tool === tool && r.title === title && JSON.stringify(r.input) === JSON.stringify(saved))
  if (!same && open.length >= MAX_OPEN) throw new ToolError(`${MAX_OPEN} actions are already waiting for approval. Ask the user to answer those first: ${appUrl("/approvals")}`)
  const request = same ?? (await db.mcpRequest.create({ data: { userId: user.id, tool, title, input: saved } }))
  if (!same) await notify({ userIds: [user.id], type: "mcp.approval", title: `Approve: ${title}`, link: "/approvals", email: "never" })
  return {
    status: "waiting_for_approval",
    done: false,
    requestId: request.id,
    action: title,
    approveAt: appUrl("/approvals"),
    next: "Nothing has happened yet. Tell the user what is waiting and give them the approveAt link; only they can approve it there. Don't call this tool again for the same action. Use get_approval_status to see the answer.",
  }
}

const isExpired = (r: { status: string; createdAt: Date }) => r.status === "PENDING" && r.createdAt.getTime() < Date.now() - EXPIRES_MS

/** Newest first: what's waiting, then what was answered. */
export async function listRequests(userId: string, take = 30) {
  const rows = await db.mcpRequest.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take })
  return rows.map((r) => ({
    id: r.id, tool: r.tool, title: r.title, input: r.input as Record<string, unknown>, result: r.result, isError: r.isError, createdAt: r.createdAt, decidedAt: r.decidedAt,
    status: isExpired(r) ? ("EXPIRED" as const) : r.status,
  }))
}

/** Takes a waiting request, so a double click or a second tab can't run it twice. Returns null when it's gone. */
export async function claimRequest(userId: string, requestId: string, approve: boolean) {
  const claimed = await db.mcpRequest.updateMany({ where: { ...openWhere(userId), id: requestId }, data: { status: approve ? "APPROVED" : "DECLINED", decidedAt: new Date() } })
  return claimed.count ? db.mcpRequest.findUnique({ where: { id: requestId } }) : null
}

export const saveResult = (requestId: string, result: string, isError: boolean) => db.mcpRequest.update({ where: { id: requestId }, data: { result, isError } })
