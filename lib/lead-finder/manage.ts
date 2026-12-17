import "server-only"

import { randomUUID } from "node:crypto"

import { logEvent, userActor } from "@/lib/audit"
import type { CurrentUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { dayKey } from "@/lib/format"
import { Prisma } from "@/lib/generated/prisma/client"
import { AREAS, COUNTRIES, isArea } from "@/lib/lead-finder/areas"
import { cleanEmail, cleanPhone, ownDomain, publicUrl } from "@/lib/lead-finder/contact"
import { addPost, blockReason, getFoundLead, GONE, isBlocked, JUDGEABLE, move, neverContact, sourceKey } from "@/lib/lead-finder/leads"
import { canTake, canWork, giveProblem, notYours } from "@/lib/lead-finder/owners"
import { checkDraft } from "@/lib/lead-finder/rules"
import { canMove, STATUSES, stageFor, statusOf, type Status } from "@/lib/lead-finder/status"

/**
 * Everything a person can do to a found lead. The page, the bulk bar and the MCP tools all call these,
 * so the AI can do exactly what a person can, with the same checks. Each returns the problems, or none.
 */

const log = (actor: CurrentUser, action: string, id: string, metadata?: Prisma.InputJsonObject) =>
  logEvent({ actor: userActor(actor), action: `lead_finder.${action}`, entity: { type: "scout_lead", id }, metadata })

/** Null when the person may change this lead, else why not (owners.ts). Every change below asks first. */
export async function workProblem(actor: CurrentUser, id: string): Promise<string | null> {
  const lead = await db.scoutLead.findUnique({ where: { id }, select: { ownerId: true, owner: { select: { name: true } } } })
  if (!lead) return GONE
  return canWork(actor, lead) ? null : notYours(lead.owner?.name ?? null)
}

export const NETWORKS = ["facebook", "instagram", "linkedin", "x", "reddit", "other"] as const
export type Network = (typeof NETWORKS)[number]

/** A city key from areas.ts, or a two-letter country code. */
export function placeOf(place: string | undefined): { area: string | null; country: string | null } | null {
  if (!place) return { area: null, country: null }
  if (isArea(place)) return { area: place, country: AREAS[place].country }
  return /^[A-Za-z]{2}$/.test(place) ? { area: null, country: place.toUpperCase() } : null
}

/** A post's first line as its name, cut at a word with "…" when long. */
const shortTitle = (text: string) => {
  const line = text.trim().split("\n")[0].trim()
  return line.length <= 90 ? line : `${line.slice(0, 90).replace(/\s+\S*$/, "")}…`
}
const tidyType = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 80)

export type NewLeadInput =
  | { kind: "SHOP"; name: string; category: string; email?: string; phone?: string; website?: string; address?: string; place?: string }
  | { kind: "POST"; network: Network; url: string; author?: string; text: string; postedAt?: string }

export async function addLead(actor: CurrentUser, input: NewLeadInput): Promise<{ id: string } | { problems: string[] }> {
  if (input.kind === "POST") {
    if (input.text.trim().length < 20) return { problems: ["Add the post's text (at least 20 characters)."] }
    if (!/^https?:\/\//i.test(input.url.trim()) || !URL.canParse(input.url.trim())) return { problems: ["Add the full link to the post, starting with https://"] }
    const postedAt = input.postedAt ? new Date(input.postedAt) : null
    if (postedAt && Number.isNaN(postedAt.getTime())) return { problems: ["The date doesn't look right."] }
    const id = await addPost({ network: input.network, url: input.url.trim(), author: input.author, title: shortTitle(input.text), text: input.text.trim(), postedAt, source: `Added by ${actor.name}` }, { addedById: actor.id, ownerId: actor.id })
    if (!id) return { problems: ["You already have this post, or its author asked not to be contacted."] }
    await log(actor, "add", id, { kind: "post" })
    return { id }
  }

  const problems: string[] = []
  const name = input.name.trim().slice(0, 200)
  if (!name) problems.push("Add the business's name.")
  const category = tidyType(input.category) || "business"
  const where = placeOf(input.place)
  if (!where) problems.push("Pick a city or a country.")
  const email = input.email?.trim() ? cleanEmail(input.email) : null
  if (input.email?.trim() && !email) problems.push("That email address doesn't look right.")
  const phone = input.phone?.trim() ? cleanPhone(input.phone, where?.country ?? "") : null
  if (input.phone?.trim() && !phone) problems.push("That phone number doesn't look right.")
  const website = input.website?.trim() ? publicUrl(input.website.trim()) : null
  if (input.website?.trim() && !website) problems.push("That website address doesn't look right.")
  if (problems.length) return { problems }

  const values = [email, phone].filter((v): v is string => Boolean(v))
  const domain = website ? ownDomain(website) : null
  if (await isBlocked({ emails: email ? [email] : [], phones: phone ? [phone] : [], domain })) return { problems: ["This business is on the do-not-contact list."] }
  const held = values.length ? await db.scoutContact.findFirst({ where: { value: { in: values } }, select: { value: true, lead: { select: { name: true } } } }) : null
  if (held) return { problems: [`${held.value} already belongs to ${held.lead.name}. Open that lead instead.`] }

  const source = `Added by ${actor.name}`.slice(0, 120)
  const lead = await db.scoutLead.create({
    data: {
      kind: "SHOP", stage: "CHECKED", sourceKey: sourceKey(`manual:${randomUUID()}`), name, category, address: input.address?.trim().slice(0, 500) || null,
      area: where!.area, country: where!.country, website, domain, source, addedById: actor.id, ownerId: actor.id, checkedAt: new Date(),
      contacts: { create: [...(email ? [{ kind: "EMAIL" as const, value: email, source }] : []), ...(phone ? [{ kind: "PHONE" as const, value: phone, source }] : [])] },
    },
    select: { id: true },
  })
  await log(actor, "add", lead.id, { kind: "business" })
  return { id: lead.id }
}

export type DetailFields = Partial<Record<"name" | "category" | "address" | "website" | "url" | "author" | "text" | "postedAt" | "place", string>>

export async function updateDetails(actor: CurrentUser, id: string, fields: DetailFields): Promise<string[]> {
  { const no = await workProblem(actor, id); if (no) return [no] }
  const lead = await getFoundLead(id)
  if (!lead || lead.stage === "EXPIRED") return [GONE]
  const data: Prisma.ScoutLeadUpdateManyMutationInput = {}
  const problems: string[] = []
  const empty = (v: string) => v.trim() === ""
  for (const [key, raw] of Object.entries(fields) as [keyof DetailFields, string][]) {
    const v = raw.trim()
    if (key === "name") { if (!v) problems.push("The name can't be empty."); else data.name = v.slice(0, 200) }
    else if (key === "category") data.category = tidyType(v) || lead.category
    else if (key === "address") data.address = v.slice(0, 500) || null
    else if (key === "website") {
      const url = empty(v) ? null : publicUrl(v)
      if (!empty(v) && !url) problems.push("That website address doesn't look right.")
      else { data.website = url; data.domain = url ? ownDomain(url) : null }
    } else if (key === "url") {
      if (!empty(v) && !(/^https?:\/\//i.test(v) && URL.canParse(v))) problems.push("Links must start with http:// or https://")
      else data.url = v || null
    } else if (key === "author") data.author = v.slice(0, 120) || null
    else if (key === "text") data.text = v.slice(0, 5000) || null
    else if (key === "postedAt") {
      const date = v ? new Date(v) : null
      if (date && Number.isNaN(date.getTime())) problems.push("The date doesn't look right.")
      else data.postedAt = date
    } else if (key === "place") {
      const where = placeOf(v)
      if (!where) problems.push("Pick a city or a country.")
      else { data.area = where.area; data.country = where.country }
    }
  }
  if (problems.length) return problems
  if (!Object.keys(data).length) return []
  if (!(await move(id, [lead.stage], data))) return [GONE]
  await log(actor, "edit", id, { fields: Object.keys(fields) })
  return []
}

/** Replaces the lead's emails and phones. `sendTo` is the email the message goes to. */
export async function setContacts(actor: CurrentUser, id: string, contacts: { kind: "EMAIL" | "PHONE"; value: string }[], sendTo?: string): Promise<string[]> {
  { const no = await workProblem(actor, id); if (no) return [no] }
  const lead = await getFoundLead(id)
  if (!lead || lead.stage === "EXPIRED") return [GONE]
  if (lead.stage === "NEVER") return ["Blocked leads keep the details they were blocked with."]
  const problems: string[] = []
  const clean = new Map<string, { kind: "EMAIL" | "PHONE"; value: string }>()
  for (const c of contacts.slice(0, 20)) {
    if (!c.value.trim()) continue
    const value = c.kind === "EMAIL" ? cleanEmail(c.value) : cleanPhone(c.value, lead.country ?? "")
    if (!value) problems.push(`${c.value.trim()} isn't a valid ${c.kind === "EMAIL" ? "email address" : "phone number"}.`)
    else clean.set(`${c.kind}:${value}`, { kind: c.kind, value })
  }
  if (problems.length) return problems
  const added = [...clean.values()].filter((c) => !lead.contacts.some((o) => o.kind === c.kind && o.value === c.value))
  const blocked = await isBlocked({ emails: added.filter((c) => c.kind === "EMAIL").map((c) => c.value), phones: added.filter((c) => c.kind === "PHONE").map((c) => c.value) })
  if (blocked) return ["One of these is on the do-not-contact list."]
  const pick = sendTo ? (sendTo.includes("@") ? cleanEmail(sendTo) : null) : null
  const source = `Added by ${actor.name}`.slice(0, 255)
  await db.$transaction(async (tx) => {
    await tx.scoutContact.deleteMany({ where: { leadId: id, NOT: { OR: [...clean.values()].map((c) => ({ kind: c.kind, value: c.value })) } } })
    if (added.length) await tx.scoutContact.createMany({ data: added.map((c) => ({ leadId: id, kind: c.kind, value: c.value, source })), skipDuplicates: true })
    const chosen = pick ? await tx.scoutContact.findFirst({ where: { leadId: id, kind: "EMAIL", value: pick }, select: { id: true } }) : null
    await tx.scoutLead.update({ where: { id }, data: { sendToId: chosen?.id ?? null } })
  })
  await log(actor, "contacts", id)
  return []
}

/** What a move writes, besides the stage. */
function moveData(to: Status, reason: string | undefined, myScore: number | null): Prisma.ScoutLeadUpdateManyMutationInput {
  const now = new Date()
  switch (to) {
    case "new":
      return { verdict: null, need: null, fit: null, proof: null, reachable: null, score: null, shownScore: myScore, problem: null, service: null, evidence: Prisma.DbNull, assessedAt: null, decidedAt: null, rejectReason: null }
    case "review": return { rejectReason: null, decidedAt: null }
    case "approved": return { rejectReason: null, decidedAt: now }
    case "sent": return { rejectReason: null }
    case "notfit": return { rejectReason: (reason?.trim() || "Moved by hand").slice(0, 120), decidedAt: now }
    default: return {}
  }
}

/** Moves a lead to any status the rules in status.ts allow. `seenStage` is the stage the person was looking at. */
export async function moveLead(actor: CurrentUser, id: string, to: Status, opts: { reason?: string; seenStage?: string } = {}): Promise<string[]> {
  { const no = await workProblem(actor, id); if (no) return [no] }
  const lead = await getFoundLead(id)
  if (!lead || (opts.seenStage && lead.stage !== opts.seenStage)) return [GONE]
  const from = statusOf(lead)
  if (to === "never") {
    if (from === "never") return ["It's already there."]
    const problems = await neverContact(id)
    if (!problems.length) await log(actor, "never", id, { from })
    return problems
  }
  const problem = canMove(lead, to, to === "approved" ? await blockReason(lead) : null)
  if (problem) return [problem]
  if (!(await move(id, [lead.stage], { stage: stageFor(to), ...moveData(to, opts.reason, lead.myScore) }))) return [GONE]
  await log(actor, "move", id, { from, to, ...(to === "notfit" && opts.reason ? { reason: opts.reason } : {}) })
  return []
}

/** Takes back the last decision: Sent (marked by hand) to Approved, Approved or Not a fit to To review. */
export async function undoDecision(actor: CurrentUser, id: string): Promise<string[]> {
  const lead = await getFoundLead(id)
  if (!lead) return [GONE]
  const back: Status | null = lead.stage === "CONTACTED" ? "approved" : lead.stage === "APPROVED" || lead.stage === "REJECTED" ? "review" : null
  if (!back) return ["There's nothing to undo on this lead."]
  return moveLead(actor, id, back, { seenStage: lead.stage })
}

/** A person's own score. Null clears it, so the AI's score shows again. */
export async function setMyScore(actor: CurrentUser, id: string, score: number | null, reason: string): Promise<string[]> {
  { const no = await workProblem(actor, id); if (no) return [no] }
  if (score !== null && !(Number.isInteger(score) && score >= 0 && score <= 100)) return ["The score must be a whole number from 0 to 100."]
  const lead = await getFoundLead(id)
  if (!lead || lead.stage === "EXPIRED") return [GONE]
  const data = score === null
    ? { myScore: null, myReason: null, scoredById: null, shownScore: lead.score }
    : { myScore: score, myReason: reason.trim().slice(0, 500) || null, scoredById: actor.id, shownScore: score }
  if (!(await move(id, [lead.stage], data))) return [GONE]
  await log(actor, "score", id, { score: score ?? "cleared" })
  return []
}

/** Saves the message as written. An empty body removes it. */
export async function saveMessage(actor: CurrentUser, id: string, subject: string, body: string): Promise<string[]> {
  { const no = await workProblem(actor, id); if (no) return [no] }
  const lead = await getFoundLead(id)
  if (!lead) return [GONE]
  if (!([...JUDGEABLE, "APPROVED"] as string[]).includes(lead.stage)) return ["Sent and blocked leads keep their message."]
  const s = subject.replace(/\r\n?/g, "\n").trim(), b = body.replace(/\r\n?/g, "\n").trim()
  if (b) {
    const problems = checkDraft(s, b)
    if (lead.kind === "SHOP" && !s) problems.push("Add a subject.")
    if (problems.length) return problems
  }
  if (lead.stage === "APPROVED" && !b) return ["Move it back to To review before removing the message."]
  if (!(await move(id, [lead.stage], { subject: b ? s || null : null, body: b || null }))) return [GONE]
  await log(actor, "message", id)
  return []
}

export async function addNote(actor: CurrentUser, id: string, text: string): Promise<string[]> {
  { const no = await workProblem(actor, id); if (no) return [no] }
  const note = text.replace(/\r\n?/g, "\n").trim().slice(0, 2000)
  if (!note) return ["Write the note first."]
  const lead = await getFoundLead(id)
  if (!lead || lead.stage === "EXPIRED") return [GONE]
  const notes = `${lead.notes ? `${lead.notes}\n\n` : ""}${dayKey(new Date())}, ${actor.name}: ${note}`.slice(-60_000)
  if (!(await move(id, [lead.stage], { notes }))) return [GONE]
  await log(actor, "note", id)
  return []
}

/** Removes the lead and what was read about it. A later search may find it again; the block list is kept. */
export async function deleteLead(actor: CurrentUser, id: string): Promise<string[]> {
  { const no = await workProblem(actor, id); if (no) return [no] }
  const lead = await db.scoutLead.findUnique({ where: { id }, select: { name: true, sentAt: true } })
  if (!lead) return [GONE]
  // Sent emails count towards the daily limit, so they stay on record.
  if (lead.sentAt) return ["The CRM emailed this lead, so it stays on record."]
  await db.scoutLead.delete({ where: { id } })
  await log(actor, "delete", id, { name: lead.name })
  return []
}

/** Makes an Unassigned lead the person's own. If two press at once, one wins. */
export async function takeLead(actor: CurrentUser, id: string): Promise<string[]> {
  const lead = await db.scoutLead.findUnique({ where: { id }, select: { ownerId: true, owner: { select: { name: true } } } })
  if (!lead) return [GONE]
  if (lead.ownerId === actor.id) return ["It's already yours."]
  if (!canTake(actor, lead)) return [lead.owner ? `${lead.owner.name} has this lead already.` : "Only team members can take a lead."]
  const { count } = await db.scoutLead.updateMany({ where: { id, ownerId: null }, data: { ownerId: actor.id } })
  if (!count) {
    const now = await db.scoutLead.findUnique({ where: { id }, select: { owner: { select: { name: true } } } })
    return [now?.owner ? `${now.owner.name} took this lead just now.` : GONE]
  }
  await log(actor, "take", id)
  return []
}

/** Hands a lead to a team member. Its owner may; so may Owners and Admins. */
export async function giveLead(actor: CurrentUser, id: string, toId: string): Promise<string[]> {
  const [lead, to] = await Promise.all([
    db.scoutLead.findUnique({ where: { id }, select: { ownerId: true, owner: { select: { name: true } } } }),
    db.user.findUnique({ where: { id: toId }, select: { id: true, role: true, name: true } }),
  ])
  if (!lead) return [GONE]
  const problem = giveProblem(actor, lead, to)
  if (problem) return [problem]
  const { count } = await db.scoutLead.updateMany({ where: { id, ownerId: lead.ownerId }, data: { ownerId: to!.id } })
  if (!count) return [GONE]
  await log(actor, "give", id, { from: lead.owner?.name ?? "nobody", to: to!.name })
  return []
}

const words: Record<string, (m: Record<string, unknown>) => string> = {
  add: () => "Added by hand",
  "post.add": () => "Added by hand",
  edit: (m) => `Edited ${Array.isArray(m.fields) ? m.fields.join(", ") : "details"}`,
  contacts: () => "Changed the contacts",
  move: (m) => `Moved from ${STATUSES[m.from as Status]?.label ?? "?"} to ${STATUSES[m.to as Status]?.label ?? "?"}${m.reason ? `: ${m.reason}` : ""}`,
  never: () => "Marked never to contact",
  score: (m) => (m.score === "cleared" ? "Removed their own score" : `Set the score to ${m.score}`),
  message: () => "Edited the message",
  note: () => "Added a note",
  judge: (m) => `Judged by AI: ${String(m.verdict)}, ${m.score} out of 100`,
  assess: (m) => `Judged by AI: ${String(m.verdict)}, ${m.score} out of 100`,
  draft: () => "AI wrote the message",
  approve: () => "Approved",
  reject: (m) => `Rejected${m.reason ? `: ${m.reason}` : ""}`,
  sent: () => "Marked as sent",
  email: () => "Emailed from the CRM",
  undo: () => "Undid the last decision",
  take: () => "Took this lead",
  give: (m) => `Gave this lead to ${String(m.to)}`,
}

/** The lead's timeline, oldest first, from the audit log. */
export async function historyOf(id: string, found?: { foundAt: Date; source: string }) {
  const events = await db.event.findMany({ where: { entityType: "scout_lead", entityId: id }, orderBy: { createdAt: "asc" }, take: 200, select: { createdAt: true, actorName: true, action: true, metadata: true } })
  const rows = events.flatMap((e) => {
    const m = (e.metadata ?? {}) as Record<string, unknown>
    const say = words[e.action.replace(/^lead_finder\./, "")]
    if (!say) return []
    return [{ at: e.createdAt, who: `${e.actorName ?? "System"}${m.via === "mcp" ? " (AI)" : ""}`, what: say(m) }]
  })
  return found && !found.source.startsWith("Added by") ? [{ at: found.foundAt, who: "Lead finder", what: `Found in ${found.source}` }, ...rows] : rows
}

/** The grouped reason for leads someone else owns (or nobody does yet). */
export const OTHERS = "belong to someone else"

/** Runs one action on many leads. Failures are grouped by reason. */
export async function bulk(ids: string[], run: (id: string) => Promise<string[]>) {
  let done = 0
  const failed = new Map<string, number>()
  for (const id of [...new Set(ids)].slice(0, 200)) {
    const problems = await run(id)
    // Every "this is X's lead" refusal counts as one reason, whoever X is.
    const reason = problems[0] && (problems[0].startsWith("This is ") || problems[0].startsWith("This lead isn't assigned")) ? OTHERS : problems[0]
    if (!problems.length) done++
    else failed.set(reason, (failed.get(reason) ?? 0) + 1)
  }
  return { done, failed: [...failed].map(([reason, count]) => ({ reason, count })) }
}

export const countryItems = Object.entries(COUNTRIES).map(([value, label]) => ({ value, label }))
