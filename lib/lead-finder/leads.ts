import "server-only"

import { createHash } from "node:crypto"

import { db } from "@/lib/db"
import { Prisma, type ScoutContact, type ScoutLead, type ScoutPage } from "@/lib/generated/prisma/client"
import type { ScoutStage } from "@/lib/generated/prisma/enums"
import { cleanEmail, cleanPhone, emailDomain, FREEMAIL } from "@/lib/lead-finder/contact"
import { checkDraft, checkEvidence, checkAiClaims, checkShopDraft, emailRule, footer, reachableBusiness, reachablePost, score, type Evidence } from "@/lib/lead-finder/rules"
import { aiFiling } from "@/lib/lead-finder/status"
import type { AreaKey } from "@/lib/lead-finder/areas"
import { isMailConfigured, mailFromAddress, sendPlainMail } from "@/lib/mail"

export type FullLead = ScoutLead & { contacts: ScoutContact[]; pages: ScoutPage[] }

/** Cold email from a normal mailbox gets flagged quickly, so a slip can't send dozens. Shared by the whole team. */
export const DAILY_LIMIT = 10
const DAY_MS = 864e5

/** Emails the CRM sent for the whole team in the last 24 hours. */
export const sentInLastDay = () => db.scoutLead.count({ where: { sentAt: { gte: new Date(Date.now() - DAY_MS) } } })

export const sourceKey = (value: string) => createHash("sha256").update(value).digest("hex")

export const getFoundLead = (id: string): Promise<FullLead | null> =>
  db.scoutLead.findUnique({ where: { id }, include: { contacts: { orderBy: { id: "asc" } }, pages: { orderBy: { id: "asc" } } } })

const valuesOf = (lead: FullLead, kind: "EMAIL" | "PHONE") => lead.contacts.filter((c) => c.kind === kind).map((c) => c.value)

/** The address a person picked first, then the shop's own-domain address, then free mailboxes. */
export function emailsOf(lead: FullLead) {
  const picked = lead.contacts.find((c) => c.id === lead.sendToId && c.kind === "EMAIL")?.value
  const rest = valuesOf(lead, "EMAIL").filter((e) => e !== picked).sort((a, b) => Number(FREEMAIL.has(a.split("@")[1])) - Number(FREEMAIL.has(b.split("@")[1])))
  return picked ? [picked, ...rest] : rest
}

/** Waiting to be judged by a batch run: checked, never judged. Newest posts first. */
export const waitingWhere: Prisma.ScoutLeadWhereInput = { stage: "CHECKED", assessedAt: null }
/** Leads the AI hasn't judged yet, optionally only one person's and one city's. */
export const waitingLeads = (take: number, opts: { area?: AreaKey; ownerId?: string } = {}) =>
  db.scoutLead.findMany({ where: { AND: [waitingWhere, { area: opts.area, ownerId: opts.ownerId }] }, orderBy: [{ kind: "desc" }, { postedAt: "desc" }, { confidence: "desc" }], take, select: { id: true, kind: true, name: true } })

/** The saved text evidence may quote from. A post's own text is page 0, and so is a shop's own record when nothing was read about it yet. */
export function evidencePages(lead: FullLead) {
  if (lead.kind === "POST") return [{ page_id: 0, kind: "post", text: `${lead.name}\n${lead.text ?? ""}` }]
  if (lead.pages.length) return lead.pages.map((p) => ({ page_id: p.id, kind: p.kind.toLowerCase(), text: p.text }))
  const record = [`Name: ${lead.name}`, `Type: ${lead.category.replaceAll("_", " ")}`, `Address: ${lead.address ?? "unknown"}`, `Website: ${lead.website ?? "none known"}`, `Social page: ${lead.url ?? "none known"}`, `Source: ${lead.source}`, ...(lead.notes ? [`Notes: ${lead.notes}`] : [])]
  return [{ page_id: 0, kind: "record", text: record.join("\n") }]
}

/** Stages the AI may judge or draft for: anything nobody approved, sent or blocked. */
export const JUDGEABLE = ["FOUND", "CHECKED", "ASSESSED", "REJECTED"] as const satisfies ScoutStage[]

// ─── Judging ────────────────────────────────────────────────────────────────

export type NewAssessment = { verdict: "contact" | "skip" | "unsure"; need: number; fit: number; proof: number; problem: string; service: string; evidence: Evidence[] }

/** Saves a judgement after checking every quote, and files the lead by it. Returns the problems instead of saving when a check fails. A person's message is kept. */
export async function saveAssessment(id: string, a: NewAssessment): Promise<{ score: number; stage: "ASSESSED" | "REJECTED" } | { problems: string[] }> {
  const lead = await getFoundLead(id)
  if (!lead || !(JUDGEABLE as readonly string[]).includes(lead.stage)) return { problems: ["Only leads that aren't approved, sent or blocked can be judged."] }
  const problems = checkEvidence(a.evidence, new Map(evidencePages(lead).map((p) => [p.page_id, p.text])))
  if (problems.length) return { problems }
  const reachable = lead.kind === "SHOP" ? reachableBusiness(valuesOf(lead, "EMAIL")) : reachablePost(lead.postedAt)
  const total = score(a, reachable)
  const filed = aiFiling(a.verdict, total, a.problem)
  const saved = await db.scoutLead.updateMany({
    where: { id, stage: lead.stage },
    data: {
      ...filed, shownScore: lead.myScore ?? total, verdict: a.verdict.toUpperCase() as "CONTACT" | "SKIP" | "UNSURE", need: a.need, fit: a.fit, proof: a.proof, reachable, score: total,
      problem: a.problem.slice(0, 500), service: a.service.slice(0, 200), evidence: a.evidence, assessedAt: new Date(), decidedAt: filed.stage === "REJECTED" ? new Date() : null,
    },
  })
  return saved.count ? { score: total, stage: filed.stage } : { problems: ["Someone moved this lead while it was being judged."] }
}

export async function saveDraft(id: string, subject: string, body: string): Promise<string[]> {
  const lead = await db.scoutLead.findUnique({ where: { id }, select: { kind: true, country: true } })
  const problems = [...checkDraft(subject, body), ...checkAiClaims(body), ...(lead?.kind === "SHOP" ? checkShopDraft(body, lead.country) : [])]
  if (problems.length) return problems
  const saved = await db.scoutLead.updateMany({ where: { id, stage: { in: [...JUDGEABLE] } }, data: { subject: subject.trim(), body: body.trim() } })
  return saved.count ? [] : ["Approved, sent and blocked leads keep their message."]
}

// ─── Do not contact ─────────────────────────────────────────────────────────

type Reach = { emails?: string[]; phones?: string[]; domain?: string | null; author?: string | null }

/** Every value that identifies this person or business. */
export function blockKeys({ emails = [], phones = [], domain, author }: Reach): { kind: "DOMAIN" | "EMAIL" | "PHONE" | "AUTHOR"; value: string }[] {
  const domains = new Set([domain, ...emails.map(emailDomain)].filter((d): d is string => Boolean(d)))
  return [
    ...emails.map((value) => ({ kind: "EMAIL" as const, value })),
    ...phones.map((value) => ({ kind: "PHONE" as const, value })),
    ...[...domains].map((value) => ({ kind: "DOMAIN" as const, value })),
    ...(author ? [{ kind: "AUTHOR" as const, value: author.toLowerCase() }] : []),
  ]
}

const reachOf = (lead: FullLead): Reach =>
  lead.kind === "POST" ? { author: lead.author && `${lead.category}:${lead.author}` } : { emails: valuesOf(lead, "EMAIL"), phones: valuesOf(lead, "PHONE"), domain: lead.domain }

export async function isBlocked(reach: Reach) {
  const keys = blockKeys(reach)
  return keys.length > 0 && (await db.scoutBlock.count({ where: { OR: keys } })) > 0
}

/** Why this lead can't be approved or emailed right now, or null. */
export async function blockReason(lead: FullLead): Promise<string | null> {
  if (await isBlocked(reachOf(lead))) return "On the do-not-contact list"
  if (lead.kind === "POST") return null
  const email = emailsOf(lead)[0]
  const rule = emailRule(lead.country, lead.company, email)
  if (!rule.allowed) return rule.note
  return email ? null : "No published email"
}

// ─── Deciding ───────────────────────────────────────────────────────────────

/** Moves a lead only if it's still where the person saw it, so two people can't decide twice. */
export const move = async (id: string, from: ScoutStage[], data: Prisma.ScoutLeadUpdateManyMutationInput) =>
  (await db.scoutLead.updateMany({ where: { id, stage: { in: from } }, data })).count > 0

export const GONE = "This lead changed since you opened it. Reload it to see the latest."

/** Permanent. Blocks every address, number and own domain we hold, so they can't come back under another record. */
export async function neverContact(id: string): Promise<string[]> {
  const lead = await getFoundLead(id)
  if (!lead || lead.stage === "EXPIRED") return [GONE]
  if (lead.stage === "NEVER") return []
  const [, moved] = await db.$transaction([
    db.scoutBlock.createMany({ data: blockKeys(reachOf(lead)), skipDuplicates: true }),
    db.scoutLead.updateMany({ where: { id, stage: lead.stage }, data: { stage: "NEVER", rejectReason: "Never contact", decidedAt: new Date() } }),
  ])
  return moved.count ? [] : [GONE]
}

// ─── Adding ─────────────────────────────────────────────────────────────────

type NewPost = { network: string; url: string; author?: string | null; title: string; text: string; postedAt?: Date | null; source: string }

/** Returns the new lead's ID, or null when it's a duplicate or its author is blocked. Throws when the link isn't a web address. */
export async function addPost(p: NewPost, by: { addedById?: string | null; ownerId?: string | null } = {}): Promise<string | null> {
  const author = p.author?.trim().replace(/^u\//, "").slice(0, 120) || null
  if (await isBlocked({ author: author && `${p.network}:${author}` })) return null
  const url = new URL(p.url)
  if (!/^https?:$/.test(url.protocol)) throw new Error("The link must start with http:// or https://")
  // Facebook permalinks keep the post ID in the query, so only tracking parts are dropped.
  for (const k of [...url.searchParams.keys()]) if (/^(utm_|fbclid|__|_rd|mibextid|share_id|context|rdt)/.test(k)) url.searchParams.delete(k)
  url.hash = ""
  const key = sourceKey(url.href)
  if (await db.scoutLead.count({ where: { sourceKey: key } })) return null
  const lead = await db.scoutLead.create({
    data: { kind: "POST", stage: "CHECKED", sourceKey: key, name: p.title.slice(0, 200), category: p.network, url: url.href, author, text: p.text.slice(0, 5000), postedAt: p.postedAt ?? null, source: p.source.slice(0, 120), addedById: by.addedById ?? null, ownerId: by.ownerId ?? null },
    select: { id: true },
  }).catch((error) => { if ((error as { code?: string }).code === "P2002") return null; throw error })
  return lead?.id ?? null
}

export type FoundShop = { id: string; name: string; category: string; address: string; area: AreaKey; country: string; company?: string; website?: string; confidence: number; emails: string[]; phones: string[]; socials: string[] }

/** Adds a shop unless we already hold its record, email or phone, or it's blocked. */
export async function addShop(s: FoundShop, source: string): Promise<"added" | "duplicate" | "blocked" | "no email"> {
  const emails = [...new Set(s.emails.map(cleanEmail).filter((e): e is string => Boolean(e)))]
  const phones = [...new Set(s.phones.map((p) => cleanPhone(p, s.country)).filter((p): p is string => Boolean(p)))]
  if (!emails.length) return "no email"
  if (await isBlocked({ emails, phones })) return "blocked"
  const key = sourceKey(s.id)
  const known = await Promise.all([db.scoutLead.count({ where: { sourceKey: key } }), db.scoutContact.count({ where: { value: { in: [...emails, ...phones] } } })])
  if (known.some(Boolean)) return "duplicate"
  await db.scoutLead.create({
    data: {
      kind: "SHOP", sourceKey: key, name: s.name.slice(0, 200), category: s.category.slice(0, 80), address: s.address.slice(0, 500), area: s.area, country: s.country, company: s.company, website: s.website, url: s.socials[0] ?? null, confidence: s.confidence, source,
      contacts: { create: [...emails.map((value) => ({ kind: "EMAIL" as const, value, source })), ...phones.map((value) => ({ kind: "PHONE" as const, value, source }))] },
    },
  })
  return "added"
}

/** After 90 days, personal details of leads nobody contacted are deleted. The name and key stay so they aren't found again. */
export async function purgeOldFoundLeads() {
  // Blocked leads keep their details: the block list holds them anyway, and the Never contact tab shows who they are.
  const where: Prisma.ScoutLeadWhereInput = { stage: { notIn: ["CONTACTED", "EXPIRED", "NEVER"] }, foundAt: { lt: new Date(Date.now() - 90 * DAY_MS) } }
  const old = (await db.scoutLead.findMany({ where, select: { id: true }, take: 500 })).map((l) => l.id)
  if (!old.length) return
  await db.$transaction([
    db.scoutContact.deleteMany({ where: { leadId: { in: old } } }),
    db.scoutPage.deleteMany({ where: { leadId: { in: old } } }),
    db.scoutLead.updateMany({ where: { id: { in: old } }, data: { stage: "EXPIRED", author: null, text: null, url: null, address: null, evidence: Prisma.DbNull, problem: null, subject: null, body: null } }),
  ])
}

// ─── Email ──────────────────────────────────────────────────────────────────

/** What goes on outreach emails. The postal address is the one in Settings → Billing. */
export async function getSender(userName: string, lead?: { country: string | null; addedById: string | null } | null) {
  const org = await db.orgSettings.findUnique({ where: { id: "org" }, select: { address: true, outreachFrom: true } })
  const address = org?.address?.trim() ?? ""
  const from = org?.outreachFrom ?? mailFromAddress()
  return { address, outreachFrom: org?.outreachFrom ?? null, from, footer: address ? footer(userName, address, lead?.country ?? null, Boolean(lead?.addedById)) : null, canSend: Boolean(address && from && isMailConfigured()) }
}

function explain(error: unknown): string {
  const { code, message } = error as { code?: string; message?: string }
  if (code === "EAUTH") return "The mail server refused the CRM's login, so nothing was sent. Check SMTP_USER and SMTP_PASSWORD on the server."
  if (code === "EDNS" || code === "ENOTFOUND" || code === "ECONNREFUSED") return "Couldn't reach the mail server, so nothing was sent."
  if (code === "EENVELOPE") return `The mail server refused the address, so nothing was sent. ${message}`
  return `Sending may have failed. Look in the Sent folder before trying again. ${message ?? ""}`
}

/** Sends one approved email. Runs only when a person presses Send, or Approve on an AI's request; the AI and the jobs can't. */
export async function sendFoundLead(id: string, userName: string): Promise<string[]> {
  const lead = await getFoundLead(id)
  const sender = await getSender(userName, lead)
  if (!lead || lead.kind !== "SHOP" || lead.stage !== "APPROVED" || !lead.subject || !lead.body) return ["This email isn't approved, or it was already sent."]
  if (!sender.canSend || !sender.footer || !sender.from) return ["Outreach email isn't set up yet. Open Sender details first."]
  const blocked = await blockReason(lead)
  const problems = blocked ? [blocked] : checkDraft(lead.subject, lead.body)
  if (problems.length) return problems
  const to = emailsOf(lead)[0]
  // Claimed first, so a double click, a second person or a crash can never send it twice.
  if (!(await move(id, ["APPROVED"], { stage: "CONTACTED", sentAt: new Date(), sentTo: to }))) return ["This email was already sent."]
  const release = () => move(id, ["CONTACTED"], { stage: "APPROVED", sentAt: null, sentTo: null })
  if ((await db.scoutLead.count({ where: { sentAt: { gte: new Date(Date.now() - DAY_MS) } } })) > DAILY_LIMIT) {
    await release()
    return [`The team has sent ${DAILY_LIMIT} emails in the last 24 hours. That's the limit, to keep your address out of spam folders.`]
  }
  try {
    await sendPlainMail({ fromName: `${userName}, Klyron`, from: sender.from, to, subject: lead.subject, text: `${lead.body}\n\n${sender.footer}` })
    return []
  } catch (error) {
    await release()
    return [explain(error)]
  }
}
