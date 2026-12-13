import "server-only"

import { z } from "zod"

import { logEvent, userActor } from "@/lib/audit"
import { can, type CurrentUser } from "@/lib/auth/dal"
import { ensureClientChannel, findAccessibleChannel } from "@/lib/chat/access"
import { postMessage } from "@/lib/chat/send"
import { db } from "@/lib/db"
import { teamCanSeeClient } from "@/lib/files/access"
import { listFiles } from "@/lib/files/queries"
import { listInvoices, listProposals } from "@/lib/finance/queries"
import { lostReasons } from "@/lib/leads/constants"
import { getLeadDetail, leadScope } from "@/lib/leads/queries"
import { getProjectDetail, projectScope } from "@/lib/projects/queries"
import { channelMessages, id, limit, noteTypes, schema, ToolError, type Tool } from "@/lib/mcp/shared"

const projectStatuses = ["PLANNING", "ACTIVE", "ON_HOLD", "COMPLETED", "CANCELLED"] as const
const taskStatuses = ["TODO", "DOING", "DONE"] as const
const taskPriorities = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const
const day = z.iso.date()

async function scopedLead(user: CurrentUser, leadId: string) {
  const lead = await db.lead.findFirst({ where: { AND: [await leadScope(user), { id: leadId }] }, include: { stage: true } })
  if (!lead) throw new ToolError("Lead not found.")
  return lead
}

async function scopedProject(user: CurrentUser, projectId: string) {
  const project = await db.project.findFirst({ where: { AND: [await projectScope(user), { id: projectId }] }, select: { id: true, clientId: true } })
  if (!project) throw new ToolError("Project not found.")
  return project
}

async function visibleClient(user: CurrentUser, clientId: string) {
  if (!(await teamCanSeeClient(user, clientId))) throw new ToolError("Client not found.")
  const client = await db.client.findUnique({ where: { id: clientId } })
  if (!client) throw new ToolError("Client not found.")
  return client
}

async function endPosition<T extends { position: number } | null>(last: T) {
  return (last?.position ?? 0) + 1
}

export const teamTools: Tool[] = [
  {
    name: "crm_overview",
    description: "Counts of open leads, active projects, overdue invoices and your due follow-ups.",
    inputSchema: schema.object({}),
    run: async (user) => {
      const now = new Date()
      const [leads, projects, finance] = await Promise.all([can(user, "leads", "READ"), can(user, "projects", "READ"), can(user, "finance", "READ")])
      return {
        openLeads: leads ? await db.lead.count({ where: { AND: [await leadScope(user), { stage: { kind: "OPEN" } }] } }) : undefined,
        activeProjects: projects ? await db.project.count({ where: { AND: [await projectScope(user), { status: { in: ["PLANNING", "ACTIVE", "ON_HOLD"] } }] } }) : undefined,
        overdueInvoices: finance ? await db.invoice.count({ where: { status: "SENT", dueDate: { lt: now }, amountPaid: { lt: db.invoice.fields.total } } }) : undefined,
        yourDueFollowUps: leads ? await db.reminder.count({ where: { assigneeId: user.id, completedAt: null, dueAt: { lte: now } } }) : undefined,
      }
    },
  },

  // ─── Leads ─────────────────────────────────────────────────────────────────
  {
    name: "search_leads",
    description: "Find leads by contact name, company or email. Returns IDs for get_lead.",
    access: { module: "leads", level: "READ" },
    inputSchema: schema.object({ query: schema.string("Name, company or email"), limit: schema.limit() }, ["query"]),
    run: async (user, input) => {
      const value = z.object({ query: z.string().trim().min(1).max(120), limit: limit() }).parse(input)
      const rows = await db.lead.findMany({
        where: { AND: [await leadScope(user), { OR: [{ name: { contains: value.query } }, { company: { contains: value.query } }, { email: { contains: value.query } }] }] },
        select: { id: true, name: true, company: true, email: true, value: true, currency: true, stage: { select: { name: true, kind: true } }, owner: { select: { name: true } }, client: { select: { id: true } }, updatedAt: true },
        orderBy: { updatedAt: "desc" },
        take: value.limit,
      })
      return rows.map(({ client, ...row }) => ({ ...row, value: Number(row.value), clientId: client?.id ?? null }))
    },
  },
  {
    name: "get_lead",
    description: "Full context for one lead: contact details, stage, value, follow-ups and the complete timeline (notes, logged conversations, calls, meetings, emails and stage changes), oldest first. Use this to understand a client conversation.",
    access: { module: "leads", level: "READ" },
    inputSchema: schema.object({ leadId: schema.string() }, ["leadId"]),
    run: async (user, input) => {
      const { leadId } = z.object({ leadId: id }).parse(input)
      const lead = await getLeadDetail(user, leadId)
      if (!lead) throw new ToolError("Lead not found.")
      const services = await db.service.findMany({ where: { id: { in: lead.serviceIds } }, select: { name: true } })
      const { serviceIds: _ids, timeline, ...rest } = lead
      void _ids
      return { ...rest, services: services.map((s) => s.name), timeline: [...timeline].reverse() }
    },
  },
  {
    name: "add_lead_note",
    description: "Log something on a lead's timeline: a note, call, meeting or email. Set occurredAt to backdate it (e.g. logging an earlier conversation).",
    access: { module: "leads", level: "WRITE" },
    inputSchema: schema.object({
      leadId: schema.string(),
      body: schema.string(undefined, { maxLength: 60_000 }),
      type: schema.string(undefined, { enum: noteTypes }),
      occurredAt: schema.string("ISO date-time; defaults to now", { format: "date-time" }),
    }, ["leadId", "body"]),
    run: async (user, input) => {
      const value = z.object({ leadId: id, body: z.string().trim().min(1).max(60_000), type: z.enum(noteTypes).default("NOTE"), occurredAt: z.iso.datetime({ offset: true }).optional() }).parse(input)
      await scopedLead(user, value.leadId)
      const note = await db.leadNote.create({
        data: { leadId: value.leadId, type: value.type, body: value.body, authorId: user.id, authorName: user.name, ...(value.occurredAt ? { occurredAt: new Date(value.occurredAt) } : {}) },
      })
      await db.lead.update({ where: { id: value.leadId }, data: { updatedAt: new Date() } })
      await logEvent({ actor: userActor(user), action: "lead.note.create", entity: { type: "lead", id: value.leadId }, metadata: { noteId: note.id, type: value.type, via: "mcp" } })
      return { id: note.id, created: true }
    },
  },
  {
    name: "update_lead",
    description: "Change a lead's stage (by stage name, e.g. \"Won\"), value or currency. Moving to a Lost stage needs lostReason.",
    access: { module: "leads", level: "WRITE" },
    inputSchema: schema.object({
      leadId: schema.string(),
      stage: schema.string("Stage name, e.g. Contacted, Proposal, Won, Lost"),
      value: { type: "number", minimum: 0 },
      currency: schema.string("3-letter code", { pattern: "^[A-Z]{3}$" }),
      lostReason: schema.string(undefined, { enum: lostReasons.map((r) => r.value) }),
      lostDetail: schema.string(undefined, { maxLength: 500 }),
    }, ["leadId"]),
    run: async (user, input) => {
      const value = z.object({
        leadId: id, stage: z.string().trim().min(1).max(60).optional(), value: z.number().min(0).max(9_999_999_999).optional(),
        currency: z.string().regex(/^[A-Z]{3}$/).optional(), lostReason: z.enum(lostReasons.map((r) => r.value) as [string, ...string[]]).optional(), lostDetail: z.string().trim().max(500).optional(),
      }).parse(input)
      const lead = await scopedLead(user, value.leadId)
      const stage = value.stage ? await db.pipelineStage.findFirst({ where: { name: value.stage } }) : null
      if (value.stage && !stage) throw new ToolError(`No stage called "${value.stage}". Stages: ${(await db.pipelineStage.findMany({ orderBy: { position: "asc" }, select: { name: true } })).map((s) => s.name).join(", ")}.`)
      const moving = stage && stage.id !== lead.stageId
      if (moving && stage.kind === "LOST" && !value.lostReason) throw new ToolError("Give a lostReason to move this lead to Lost.")

      const last = moving ? await db.lead.findFirst({ where: { stageId: stage.id }, orderBy: { position: "desc" }, select: { position: true } }) : null
      await db.lead.update({
        where: { id: lead.id },
        data: {
          ...(value.value !== undefined ? { value: value.value } : {}),
          ...(value.currency ? { currency: value.currency } : {}),
          ...(moving
            ? {
                stageId: stage.id,
                position: await endPosition(last),
                closedAt: stage.kind === "OPEN" ? null : new Date(),
                ...(stage.kind === "LOST" ? { lostReason: value.lostReason, lostDetail: value.lostDetail ?? null } : { lostReason: null, lostDetail: null }),
              }
            : {}),
        },
      })
      if (moving) await logEvent({ actor: userActor(user), action: stage.kind === "LOST" ? "lead.lost" : "lead.stage", entity: { type: "lead", id: lead.id }, metadata: { from: lead.stage.name, to: stage.name, via: "mcp" } })
      if (value.value !== undefined || value.currency) await logEvent({ actor: userActor(user), action: "lead.update", entity: { type: "lead", id: lead.id }, metadata: { value: value.value, currency: value.currency, via: "mcp" } })
      return { updated: true, stage: (stage ?? lead.stage).name }
    },
  },
  {
    name: "add_follow_up",
    description: "Schedule a follow-up reminder on a lead. It notifies the assignee (you by default) when due.",
    access: { module: "leads", level: "WRITE" },
    inputSchema: schema.object({ leadId: schema.string(), note: schema.string(undefined, { maxLength: 255 }), dueAt: schema.string("ISO date-time", { format: "date-time" }), assigneeId: schema.string("Team member ID; defaults to you") }, ["leadId", "note", "dueAt"]),
    run: async (user, input) => {
      const value = z.object({ leadId: id, note: z.string().trim().min(1).max(255), dueAt: z.iso.datetime({ offset: true }), assigneeId: id.optional() }).parse(input)
      await scopedLead(user, value.leadId)
      const assigneeId = value.assigneeId ?? user.id
      if (!(await db.user.count({ where: { id: assigneeId, status: "ACTIVE", role: { not: "CLIENT" } } }))) throw new ToolError("Assignee not found.")
      const reminder = await db.reminder.create({ data: { leadId: value.leadId, note: value.note, dueAt: new Date(value.dueAt), assigneeId, createdById: user.id } })
      await logEvent({ actor: userActor(user), action: "lead.reminder.create", entity: { type: "lead", id: value.leadId }, metadata: { reminderId: reminder.id, via: "mcp" } })
      return { id: reminder.id, created: true }
    },
  },

  // ─── Clients ───────────────────────────────────────────────────────────────
  {
    name: "search_clients",
    description: "Find clients by name, contact or email. Returns IDs for get_client.",
    access: { module: "clients", level: "READ" },
    inputSchema: schema.object({ query: schema.string("Leave empty to list recent clients"), limit: schema.limit() }),
    run: async (user, input) => {
      const value = z.object({ query: z.string().trim().max(120).default(""), limit: limit() }).parse(input)
      const rows = await db.client.findMany({
        where: value.query ? { OR: [{ name: { contains: value.query } }, { contactName: { contains: value.query } }, { email: { contains: value.query } }] } : {},
        select: { id: true, name: true, contactName: true, email: true, leadId: true, owner: { select: { name: true } }, _count: { select: { projects: true } }, updatedAt: true },
        orderBy: { updatedAt: "desc" },
        take: value.limit,
      })
      const visible = await Promise.all(rows.map((row) => teamCanSeeClient(user, row.id)))
      return rows.filter((_, i) => visible[i])
    },
  },
  {
    name: "get_client",
    description: "Everything about one client: details and internal notes, the original lead (with get_lead for its timeline), projects, invoices and proposals, recent portal messages and shared files. Sections you lack access to are left out.",
    access: { module: "clients", level: "READ" },
    inputSchema: schema.object({ clientId: schema.string(), messages: { type: "number", minimum: 0, maximum: 200, description: "Recent portal messages to include (default 30)" } }, ["clientId"]),
    run: async (user, input) => {
      const value = z.object({ clientId: id, messages: z.number().int().min(0).max(200).default(30) }).parse(input)
      const client = await visibleClient(user, value.clientId)
      const [canProjects, canFinance, canChat, canFiles, owner] = await Promise.all([
        can(user, "projects", "READ"), can(user, "finance", "READ"), can(user, "chat", "READ"), can(user, "files", "READ"),
        client.ownerId ? db.user.findUnique({ where: { id: client.ownerId }, select: { name: true } }) : null,
      ])
      const channel = canChat ? await findAccessibleChannel(user, (await ensureClientChannel(client.id)).id) : null
      return {
        id: client.id, name: client.name, contactName: client.contactName, email: client.email, phone: client.phone, website: client.website,
        owner: owner?.name ?? null, internalNotes: client.notes, leadId: client.leadId, createdAt: client.createdAt.toISOString(),
        projects: canProjects
          ? await db.project.findMany({ where: { AND: [await projectScope(user), { clientId: client.id }] }, select: { id: true, name: true, status: true, startDate: true, dueDate: true, _count: { select: { tasks: true } } }, orderBy: { updatedAt: "desc" } })
          : undefined,
        invoices: canFinance ? (await listInvoices({ clientId: client.id })).map(({ id, number, status, currency, total, balance, dueDate }) => ({ id, number, status, currency, total, balance, dueDate })) : undefined,
        proposals: canFinance ? (await listProposals({ clientId: client.id })).map(({ id, number, title, status, currency, total }) => ({ id, number, title, status, currency, total })) : undefined,
        portalMessages: channel && value.messages ? await channelMessages(channel.id, value.messages) : undefined,
        files: canFiles ? (await listFiles(user, { clientId: client.id })).slice(0, 50).map((f) => ({ id: f.id, name: f.name, kind: f.kind, createdAt: f.createdAt })) : undefined,
      }
    },
  },
  {
    name: "update_client_notes",
    description: "Add to (or replace) a client's internal notes. Internal only: never shown in the client portal.",
    access: { module: "clients", level: "WRITE" },
    inputSchema: schema.object({ clientId: schema.string(), text: schema.string(undefined, { maxLength: 20_000 }), mode: schema.string("append (default) adds a dated entry; replace overwrites", { enum: ["append", "replace"] }) }, ["clientId", "text"]),
    run: async (user, input) => {
      const value = z.object({ clientId: id, text: z.string().trim().min(1).max(20_000), mode: z.enum(["append", "replace"]).default("append") }).parse(input)
      const client = await visibleClient(user, value.clientId)
      const entry = `[${new Date().toISOString().slice(0, 10)} · ${user.name}] ${value.text}`
      const notes = value.mode === "replace" ? value.text : client.notes ? `${client.notes}\n\n${entry}` : entry
      if (notes.length > 60_000) throw new ToolError("Notes would exceed 60,000 characters. Summarise and use mode \"replace\".")
      await db.client.update({ where: { id: client.id }, data: { notes } })
      await logEvent({ actor: userActor(user), action: "client.update", entity: { type: "client", id: client.id }, metadata: { field: "notes", mode: value.mode, via: "mcp" } })
      return { updated: true }
    },
  },
  {
    name: "get_client_messages",
    description: "Read the portal conversation with a client (what they see under Messages), oldest first. Page back with before = the oldest message's 'at'.",
    access: { module: "chat", level: "READ" },
    inputSchema: schema.object({ clientId: schema.string(), limit: schema.limit(200), before: schema.string("ISO date-time", { format: "date-time" }) }, ["clientId"]),
    run: async (user, input) => {
      const value = z.object({ clientId: id, limit: limit(200, 50), before: z.iso.datetime({ offset: true }).optional() }).parse(input)
      await visibleClient(user, value.clientId)
      const channel = await findAccessibleChannel(user, (await ensureClientChannel(value.clientId)).id)
      if (!channel) throw new ToolError("You can't see this client's messages.")
      return channelMessages(channel.id, value.limit, value.before ? new Date(value.before) : undefined)
    },
  },
  {
    name: "send_client_message",
    description: "Post a message in a client's portal conversation, as you. The client sees it and may be notified by email.",
    access: { module: "chat", level: "WRITE" },
    inputSchema: schema.object({ clientId: schema.string(), body: schema.string(undefined, { maxLength: 10_000 }) }, ["clientId", "body"]),
    run: async (user, input) => {
      const value = z.object({ clientId: id, body: z.string().trim().min(1).max(10_000) }).parse(input)
      await visibleClient(user, value.clientId)
      const result = await postMessage(user, { channelId: (await ensureClientChannel(value.clientId)).id, body: value.body, fileIds: [] })
      if (!result.ok) throw new ToolError(result.error)
      return { sent: true, messageId: result.messageId }
    },
  },

  // ─── Projects ──────────────────────────────────────────────────────────────
  {
    name: "list_projects",
    description: "List projects, optionally for one client or status.",
    access: { module: "projects", level: "READ" },
    inputSchema: schema.object({ clientId: schema.string(), status: schema.string(undefined, { enum: projectStatuses }), limit: schema.limit() }),
    run: async (user, input) => {
      const value = z.object({ clientId: id.optional(), status: z.enum(projectStatuses).optional(), limit: limit() }).parse(input)
      return db.project.findMany({
        where: { AND: [await projectScope(user), { status: value.status, clientId: value.clientId }] },
        select: { id: true, name: true, status: true, startDate: true, dueDate: true, client: { select: { id: true, name: true } }, owner: { select: { name: true } }, _count: { select: { tasks: true } } },
        orderBy: { updatedAt: "desc" },
        take: value.limit,
      })
    },
  },
  {
    name: "get_project",
    description: "Full project context: brief, status, members, milestones, every task (status, priority, assignee, due date, description) and recent activity.",
    access: { module: "projects", level: "READ" },
    inputSchema: schema.object({ projectId: schema.string() }, ["projectId"]),
    run: async (user, input) => {
      const { projectId } = z.object({ projectId: id }).parse(input)
      const project = await getProjectDetail(user, projectId)
      if (!project) throw new ToolError("Project not found.")
      return project
    },
  },
  {
    name: "create_project_task",
    description: "Add a task to a project.",
    access: { module: "projects", level: "WRITE" },
    inputSchema: schema.object({
      projectId: schema.string(), title: schema.string(undefined, { maxLength: 200 }), description: schema.string(undefined, { maxLength: 20_000 }),
      status: schema.string(undefined, { enum: taskStatuses }), priority: schema.string(undefined, { enum: taskPriorities }),
      dueDate: schema.string("YYYY-MM-DD", { format: "date" }), assigneeId: schema.string("Team member ID"), milestoneId: schema.string(),
    }, ["projectId", "title"]),
    run: async (user, input) => {
      const value = z.object({
        projectId: id, title: z.string().trim().min(1).max(200), description: z.string().trim().max(20_000).optional(),
        status: z.enum(taskStatuses).default("TODO"), priority: z.enum(taskPriorities).default("MEDIUM"), dueDate: day.optional(), assigneeId: id.optional(), milestoneId: id.optional(),
      }).parse(input)
      const project = await scopedProject(user, value.projectId)
      if (value.assigneeId && !(await db.user.count({ where: { id: value.assigneeId, status: "ACTIVE", role: { not: "CLIENT" } } }))) throw new ToolError("Assignee not found.")
      if (value.milestoneId && !(await db.milestone.count({ where: { id: value.milestoneId, projectId: project.id } }))) throw new ToolError("Milestone not found in this project.")
      const last = await db.task.findFirst({ where: { projectId: project.id, status: value.status }, orderBy: { position: "desc" }, select: { position: true } })
      const task = await db.task.create({
        data: {
          projectId: project.id, title: value.title, description: value.description || null, status: value.status, priority: value.priority,
          dueDate: value.dueDate ? new Date(`${value.dueDate}T00:00:00.000Z`) : null, assigneeId: value.assigneeId ?? null, milestoneId: value.milestoneId ?? null,
          position: await endPosition(last), createdById: user.id, completedAt: value.status === "DONE" ? new Date() : null,
        },
      })
      await logEvent({ actor: userActor(user), action: "task.create", entity: { type: "project", id: project.id }, metadata: { title: task.title, via: "mcp" } })
      return { id: task.id, created: true }
    },
  },
  {
    name: "update_project_task",
    description: "Change a task's status, priority, title, description, due date or assignee. Pass null to clear dueDate or assigneeId.",
    access: { module: "projects", level: "WRITE" },
    inputSchema: schema.object({
      taskId: schema.string(), title: schema.string(undefined, { maxLength: 200 }), description: schema.string(undefined, { maxLength: 20_000 }),
      status: schema.string(undefined, { enum: taskStatuses }), priority: schema.string(undefined, { enum: taskPriorities }),
      dueDate: { type: ["string", "null"], format: "date" }, assigneeId: { type: ["string", "null"] },
    }, ["taskId"]),
    run: async (user, input) => {
      const value = z.object({
        taskId: id, title: z.string().trim().min(1).max(200).optional(), description: z.string().trim().max(20_000).optional(),
        status: z.enum(taskStatuses).optional(), priority: z.enum(taskPriorities).optional(), dueDate: day.nullable().optional(), assigneeId: id.nullable().optional(),
      }).parse(input)
      const task = await db.task.findUnique({ where: { id: value.taskId }, select: { id: true, projectId: true, status: true, title: true } })
      if (!task) throw new ToolError("Task not found.")
      await scopedProject(user, task.projectId)
      if (value.assigneeId && !(await db.user.count({ where: { id: value.assigneeId, status: "ACTIVE", role: { not: "CLIENT" } } }))) throw new ToolError("Assignee not found.")
      const moving = value.status && value.status !== task.status
      const last = moving ? await db.task.findFirst({ where: { projectId: task.projectId, status: value.status }, orderBy: { position: "desc" }, select: { position: true } }) : null
      await db.task.update({
        where: { id: task.id },
        data: {
          title: value.title, description: value.description, priority: value.priority,
          ...(value.dueDate !== undefined ? { dueDate: value.dueDate ? new Date(`${value.dueDate}T00:00:00.000Z`) : null } : {}),
          ...(value.assigneeId !== undefined ? { assigneeId: value.assigneeId } : {}),
          ...(moving ? { status: value.status, position: await endPosition(last), completedAt: value.status === "DONE" ? new Date() : null } : {}),
        },
      })
      await logEvent({ actor: userActor(user), action: moving ? "task.status" : "task.update", entity: { type: "project", id: task.projectId }, metadata: { title: value.title ?? task.title, ...(moving ? { from: task.status, to: value.status } : {}), via: "mcp" } })
      return { updated: true }
    },
  },

  // ─── Finance ───────────────────────────────────────────────────────────────
  {
    name: "list_invoices",
    description: "Recent invoices with balances and due dates, optionally for one client.",
    access: { module: "finance", level: "READ" },
    inputSchema: schema.object({ clientId: schema.string(), status: schema.string(undefined, { enum: ["DRAFT", "SENT", "PAID", "VOID"] }), limit: schema.limit() }),
    run: async (user, input) => {
      const value = z.object({ clientId: id.optional(), status: z.enum(["DRAFT", "SENT", "PAID", "VOID"]).optional(), limit: limit() }).parse(input)
      if (value.clientId) await visibleClient(user, value.clientId)
      const rows = await db.invoice.findMany({ where: { status: value.status, clientId: value.clientId }, select: { id: true, number: true, status: true, currency: true, total: true, amountPaid: true, dueDate: true, client: { select: { id: true, name: true } } }, orderBy: { createdAt: "desc" }, take: value.limit })
      return rows.map((row) => ({ ...row, total: Number(row.total), amountPaid: Number(row.amountPaid), balance: Number(row.total) - Number(row.amountPaid) }))
    },
  },
]
