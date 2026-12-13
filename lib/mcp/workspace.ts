import "server-only"

import { z } from "zod"

import { convertLeadToClient, deleteLeadNote, deleteReminder, setReminderDone, updateLead } from "@/lib/actions/leads"
import { deleteClient } from "@/lib/actions/clients"
import { addMilestone, createProject, deleteMilestone, deleteProject, deleteTask, setMilestoneDone, updateMilestone, updateProject } from "@/lib/actions/projects"
import { formData, run, submit } from "@/lib/ai/tools"
import { db } from "@/lib/db"
import { toDateOnly } from "@/lib/format"
import { currencies, leadSources } from "@/lib/leads/constants"
import { leadScope } from "@/lib/leads/queries"
import { id, schema, ToolError, type JsonSchema, type Tool } from "@/lib/mcp/shared"
import { projectStatuses } from "@/lib/projects/constants"
import { projectScope } from "@/lib/projects/queries"

// Leads, clients and projects for MCP. Every change goes through the same server actions as the
// CRM's forms. Anything that deletes is held for approval by lib/mcp/approvals.ts.

const day = z.union([z.literal(""), z.iso.date()])
const dayOrEmpty = schema.string("YYYY-MM-DD, or an empty string to clear it")
const person = schema.string("Team member ID from list_team_members, or \"none\"")
const ids: JsonSchema = { type: "array", items: schema.string(), maxItems: 50 }

/** Leaves out what the caller didn't pass, so merging keeps the saved value. */
const given = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>

async function serviceIds(names: string[]) {
  const services = await db.service.findMany({ select: { id: true, name: true } })
  return names.map((name) => {
    const match = services.find((s) => s.name.toLowerCase() === name.trim().toLowerCase())
    if (!match) throw new ToolError(`No service called "${name}". Services: ${services.map((s) => s.name).join(", ")}.`)
    return match.id
  })
}

/** A tool that takes one record ID and runs a `{ ok, error }` action on it. */
const byId = (name: string, description: string, module: "leads" | "clients" | "projects", key: string, action: (id: string) => Promise<{ ok: boolean; error?: string; message?: string }>): Tool => ({
  name, description, access: { module, level: "WRITE" },
  inputSchema: schema.object({ [key]: schema.string() }, [key]),
  run: async (_user, input) => run(() => action(z.object({ [key]: id }).parse(input)[key])),
})

export const recordTools: Tool[] = [
  {
    name: "list_team_members",
    description: "Names and IDs of the team, for assigning work or starting a direct message. Read only.",
    access: { module: "team", level: "READ" },
    inputSchema: schema.object({}),
    run: async (user) => (await db.user.findMany({ where: { status: "ACTIVE", role: { not: "CLIENT" } }, select: { id: true, name: true, title: true }, orderBy: { name: "asc" } })).map((m) => ({ ...m, you: m.id === user.id })),
  },

  // Leads
  {
    name: "edit_lead_details",
    description: "Change a lead's name, contact details, source, owner or services. Only the fields you pass change. For stage or value use update_lead.",
    access: { module: "leads", level: "WRITE" },
    inputSchema: schema.object({
      leadId: schema.string(), name: schema.string(), company: schema.string(), email: schema.string(), phone: schema.string(), website: schema.string(),
      source: schema.string(undefined, { enum: leadSources }), ownerId: person, services: { type: "array", items: schema.string(), description: "Service names. Replaces the current list." },
    }, ["leadId"]),
    run: async (user, input) => {
      const { leadId, services, ...v } = z.object({
        leadId: id, name: z.string().optional(), company: z.string().optional(), email: z.string().optional(), phone: z.string().optional(), website: z.string().optional(),
        source: z.enum(leadSources).optional(), ownerId: z.string().max(40).optional(), services: z.array(z.string()).max(30).optional(),
      }).parse(input)
      const lead = await db.lead.findFirst({ where: { AND: [await leadScope(user), { id: leadId }] }, include: { services: true } })
      if (!lead) throw new ToolError("Lead not found.")
      // The form replaces every field, so start from what's saved.
      const data = formData({
        leadId, name: lead.name, company: lead.company, email: lead.email, phone: lead.phone, website: lead.website, source: lead.source,
        value: Number(lead.value), currency: z.enum(currencies).parse(lead.currency), ownerId: lead.ownerId ?? "none", ...given(v),
      })
      for (const serviceId of services ? await serviceIds(services) : lead.services.map((s) => s.serviceId)) data.append("serviceIds", serviceId)
      return submit(updateLead, data)
    },
  },
  byId("convert_lead_to_client", "Turn a lead into a client and move the lead to Won.", "leads", "leadId", convertLeadToClient),
  byId("delete_lead_note", "Delete a note from a lead's timeline (its id is in get_lead).", "leads", "noteId", deleteLeadNote),
  {
    name: "complete_follow_up",
    description: "Mark a follow-up as done, or open it again with done: false (ids are under reminders in get_lead).",
    access: { module: "leads", level: "WRITE" },
    inputSchema: schema.object({ followUpId: schema.string(), done: { type: "boolean" } }, ["followUpId"]),
    run: async (_user, input) => {
      const v = z.object({ followUpId: id, done: z.boolean().default(true) }).parse(input)
      return run(() => setReminderDone(v.followUpId, v.done))
    },
  },
  byId("delete_follow_up", "Delete a follow-up from a lead.", "leads", "followUpId", deleteReminder),

  // Clients
  byId("delete_client", "Delete a client. Refused while it has projects, invoices or proposals.", "clients", "clientId", deleteClient),

  // Projects
  {
    name: "create_project",
    description: "Create a project for a client.",
    access: { module: "projects", level: "WRITE" },
    inputSchema: schema.object({
      clientId: schema.string(), name: schema.string(), description: schema.string(), service: schema.string("Service name"), ownerId: person, memberIds: ids,
      status: schema.string(undefined, { enum: projectStatuses }), startDate: dayOrEmpty, dueDate: dayOrEmpty,
    }, ["clientId", "name"]),
    run: async (_user, input) => {
      const { service, memberIds, ...v } = z.object({
        clientId: id, name: z.string(), description: z.string().default(""), service: z.string().optional(), ownerId: z.string().max(40).default("none"), memberIds: z.array(id).max(50).default([]),
        status: z.enum(projectStatuses).default("PLANNING"), startDate: day.default(""), dueDate: day.default(""),
      }).parse(input)
      const data = formData({ ...v, serviceId: service ? (await serviceIds([service]))[0] : "none" })
      for (const memberId of memberIds) data.append("memberIds", memberId)
      return submit(createProject, data)
    },
  },
  {
    name: "update_project",
    description: "Change a project's name, brief, status, dates, service, owner or members. Only the fields you pass change; memberIds replaces the whole list.",
    access: { module: "projects", level: "WRITE" },
    inputSchema: schema.object({
      projectId: schema.string(), name: schema.string(), description: schema.string(), service: schema.string("Service name, or an empty string for none"), ownerId: person, memberIds: ids,
      status: schema.string(undefined, { enum: projectStatuses }), startDate: dayOrEmpty, dueDate: dayOrEmpty,
    }, ["projectId"]),
    run: async (user, input) => {
      const { projectId, service, memberIds, ...v } = z.object({
        projectId: id, name: z.string().optional(), description: z.string().optional(), service: z.string().optional(), ownerId: z.string().max(40).optional(), memberIds: z.array(id).max(50).optional(),
        status: z.enum(projectStatuses).optional(), startDate: day.optional(), dueDate: day.optional(),
      }).parse(input)
      const p = await db.project.findFirst({ where: { AND: [await projectScope(user), { id: projectId }] }, include: { members: true } })
      if (!p) throw new ToolError("Project not found.")
      const serviceId = service === undefined ? (p.serviceId ?? "none") : service ? (await serviceIds([service]))[0] : "none"
      const data = formData({
        projectId, name: p.name, description: p.description, clientId: p.clientId, ownerId: p.ownerId ?? "none", status: p.status,
        startDate: toDateOnly(p.startDate), dueDate: toDateOnly(p.dueDate), ...given(v), serviceId,
      })
      for (const memberId of memberIds ?? p.members.map((m) => m.userId)) data.append("memberIds", memberId)
      return submit(updateProject, data)
    },
  },
  byId("delete_project", "Delete a project with its milestones and tasks.", "projects", "projectId", deleteProject),
  {
    name: "add_milestone",
    description: "Add a milestone to a project.",
    access: { module: "projects", level: "WRITE" },
    inputSchema: schema.object({ projectId: schema.string(), name: schema.string(), dueDate: dayOrEmpty }, ["projectId", "name"]),
    run: async (_user, input) => submit(addMilestone, formData(z.object({ projectId: id, name: z.string(), dueDate: day.default("") }).parse(input))),
  },
  {
    name: "update_milestone",
    description: "Rename a milestone, change its date, or mark it done or not done.",
    access: { module: "projects", level: "WRITE" },
    inputSchema: schema.object({ milestoneId: schema.string(), name: schema.string(), dueDate: dayOrEmpty, done: { type: "boolean" } }, ["milestoneId"]),
    run: async (_user, input) => {
      const v = z.object({ milestoneId: id, name: z.string().optional(), dueDate: day.optional(), done: z.boolean().optional() }).parse(input)
      const m = await db.milestone.findUnique({ where: { id: v.milestoneId } })
      if (!m) throw new ToolError("Milestone not found.")
      if (v.name !== undefined || v.dueDate !== undefined) await run(() => updateMilestone(m.id, { name: v.name ?? m.name, dueDate: v.dueDate ?? toDateOnly(m.dueDate) ?? "" }))
      if (v.done !== undefined) await run(() => setMilestoneDone(m.id, v.done!))
      return { ok: true }
    },
  },
  byId("delete_milestone", "Delete a milestone. Its tasks stay in the project.", "projects", "milestoneId", deleteMilestone),
  byId("delete_task", "Delete a task.", "projects", "taskId", deleteTask),
]
