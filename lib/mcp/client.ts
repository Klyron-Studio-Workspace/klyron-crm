import "server-only"

import { z } from "zod"

import { can, type CurrentUser } from "@/lib/auth/dal"
import { ensureClientChannel, findAccessibleChannel } from "@/lib/chat/access"
import { postMessage } from "@/lib/chat/send"
import { db } from "@/lib/db"
import { listFiles } from "@/lib/files/queries"
import { getClientBilling } from "@/lib/finance/queries"
import { getPortalProject, getPortalProjects } from "@/lib/projects/queries"
import { channelMessages, id, limit, schema, ToolError, type Tool } from "@/lib/mcp/shared"

/**
 * Tools for client portal accounts. Every query is pinned to the caller's own clientId and
 * returns only what the portal itself shows: no leads, internal notes, task details or team data.
 */
function clientIdOf(user: CurrentUser) {
  if (user.role !== "CLIENT" || !user.clientId) throw new ToolError("Not a client account.")
  return user.clientId
}

async function myChannel(user: CurrentUser) {
  const channel = await findAccessibleChannel(user, (await ensureClientChannel(clientIdOf(user))).id)
  if (!channel) throw new ToolError("Messages aren't available on your account.")
  return channel
}

export const clientTools: Tool[] = [
  {
    name: "my_account",
    description: "Your company's account with Klyron Studio: projects at a glance and any outstanding balance.",
    inputSchema: schema.object({}),
    run: async (user) => {
      const clientId = clientIdOf(user)
      const [client, projects, canBilling] = await Promise.all([
        db.client.findUnique({ where: { id: clientId }, select: { name: true, contactName: true, email: true, website: true } }),
        getPortalProjects(clientId),
        can(user, "finance", "READ"),
      ])
      return {
        company: client?.name, contactName: client?.contactName, email: client?.email, website: client?.website,
        projects: projects.map(({ id, name, status, dueDate, progress }) => ({ id, name, status, dueDate, progress })),
        outstanding: canBilling ? (await getClientBilling(clientId, { includeDrafts: false })).outstanding : undefined,
      }
    },
  },
  {
    name: "list_my_projects",
    description: "Your projects with status, due date and progress.",
    access: { module: "projects", level: "READ" },
    inputSchema: schema.object({}),
    run: async (user) => getPortalProjects(clientIdOf(user)),
  },
  {
    name: "get_my_project",
    description: "One of your projects: status, timeline, progress and milestones.",
    access: { module: "projects", level: "READ" },
    inputSchema: schema.object({ projectId: schema.string() }, ["projectId"]),
    run: async (user, input) => {
      const { projectId } = z.object({ projectId: id }).parse(input)
      const project = await getPortalProject(clientIdOf(user), projectId)
      if (!project) throw new ToolError("Project not found.")
      return project
    },
  },
  {
    name: "list_my_billing",
    description: "Your invoices and proposals (sent ones only) and the outstanding balance per currency.",
    access: { module: "finance", level: "READ" },
    inputSchema: schema.object({}),
    run: async (user) => {
      const billing = await getClientBilling(clientIdOf(user), { includeDrafts: false })
      return {
        outstanding: billing.outstanding,
        invoices: billing.invoices.map(({ id, number, status, currency, total, balance, issueDate, dueDate }) => ({ id, number, status, currency, total, balance, issueDate, dueDate })),
        proposals: billing.proposals.map(({ id, number, title, status, currency, total }) => ({ id, number, title, status, currency, total })),
      }
    },
  },
  {
    name: "list_my_files",
    description: "Files shared between you and Klyron Studio.",
    access: { module: "files", level: "READ" },
    inputSchema: schema.object({ limit: schema.limit() }),
    run: async (user, input) => {
      const value = z.object({ limit: limit() }).parse(input)
      clientIdOf(user)
      return (await listFiles(user)).slice(0, value.limit).map((f) => ({ id: f.id, name: f.name, kind: f.kind, size: f.size, createdAt: f.createdAt }))
    },
  },
  {
    name: "get_my_messages",
    description: "Your conversation with the Klyron team, oldest first. Page back with before = the oldest message's 'at'.",
    access: { module: "chat", level: "READ" },
    inputSchema: schema.object({ limit: schema.limit(200), before: schema.string("ISO date-time", { format: "date-time" }) }),
    run: async (user, input) => {
      const value = z.object({ limit: limit(200, 50), before: z.iso.datetime({ offset: true }).optional() }).parse(input)
      return channelMessages((await myChannel(user)).id, value.limit, value.before ? new Date(value.before) : undefined)
    },
  },
  {
    name: "send_message_to_studio",
    description: "Send a message to the Klyron team, as you. Confirm the wording with the user before sending.",
    access: { module: "chat", level: "WRITE" },
    inputSchema: schema.object({ body: schema.string(undefined, { maxLength: 10_000 }) }, ["body"]),
    run: async (user, input) => {
      const value = z.object({ body: z.string().trim().min(1).max(10_000) }).parse(input)
      const result = await postMessage(user, { channelId: (await myChannel(user)).id, body: value.body, fileIds: [] })
      if (!result.ok) throw new ToolError(result.error)
      return { sent: true, messageId: result.messageId }
    },
  },
]
