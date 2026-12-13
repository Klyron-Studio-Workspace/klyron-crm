"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { z } from "zod"

import type { FormState } from "@/lib/actions/state"
import { logEvent, userActor } from "@/lib/audit"
import { can, requireTeamUser, type CurrentUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { isLeadAiConfigured } from "@/lib/leads/ai"
import { isArea } from "@/lib/lead-finder/areas"
import { readFilters } from "@/lib/lead-finder/filters"
import { isJob, startJob, stopJob } from "@/lib/lead-finder/jobs"
import { addPost, approve, getSender, markContacted, neverContact, reject, sendFoundLead, undo } from "@/lib/lead-finder/leads"

const PAGE = "/productivity/lead-finder"

async function requireFinder() {
  const user = await requireTeamUser()
  if (!(await can(user, "leads", "WRITE"))) throw new Error("You don't have permission to edit leads.")
  return user
}

// Browsers send textareas with \r\n, which would double the line breaks in the email.
const text = (f: FormData, key: string) => String(f.get(key) ?? "").replace(/\r\n?/g, "\n").trim()
const log = (user: CurrentUser, action: string, id?: string, metadata?: Record<string, string>) =>
  logEvent({ actor: userActor(user), action: `lead_finder.${action}`, entity: id ? { type: "scout_lead", id } : undefined, metadata })

/** Stay on the same list and move to the next lead. The page falls back to the first one. */
const onward = (f: FormData, view: string, did: string, id: string): never =>
  redirect(`${PAGE}?${new URLSearchParams({ view: text(f, "f_view") === "all" ? "all" : view, ...readFilters((key) => f.get(`f_${key}`)), lead: text(f, "next"), did, was: id })}`)

export async function decideFoundLead(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const id = text(f, "id")
  const what = text(f, "do")
  const reason = text(f, "reason")
  let problems: string[]
  if (what === "approve") problems = await approve(id, text(f, "subject"), text(f, "body"))
  else if (what === "never") problems = await neverContact(id)
  else if (what === "reject") problems = reason ? await reject(id, reason) : ["Pick a reason first, so you can see later why you said no."]
  else if (what === "sent") problems = await markContacted(id)
  else throw new Error("Unknown button")
  if (problems.length) return { error: problems.join(" ") }
  await log(user, what, id, reason && what === "reject" ? { reason } : undefined)
  return onward(f, text(f, "view"), what, id)
}

export async function undoFoundLead(f: FormData) {
  const user = await requireFinder()
  const id = text(f, "id")
  const undone = await undo(id)
  if (undone) await log(user, "undo", id)
  redirect(undone ? `${PAGE}?lead=${id}` : PAGE)
}

/** Sends one approved email. The person has confirmed it in the browser. */
export async function emailFoundLead(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const id = text(f, "id")
  const problems = await sendFoundLead(id, user.name)
  if (problems.length) return { error: problems.join(" ") }
  await log(user, "email", id)
  return onward(f, "approved", "emailed", id)
}

const networks = ["facebook", "instagram", "linkedin", "x", "reddit", "other"] as const
const postSchema = z.object({ network: z.enum(networks), url: z.url({ protocol: /^https?$/ }), text: z.string().min(20), postedAt: z.union([z.literal(""), z.iso.date()]) })

export async function pasteFoundPost(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const values = { network: text(f, "network"), url: text(f, "url"), author: text(f, "author"), text: text(f, "text"), postedAt: text(f, "postedAt") }
  const parsed = postSchema.safeParse(values)
  if (!parsed.success) return { error: "Add the full link, starting with https://, and the post's text (at least 20 characters).", values }
  const { network, url, text: body, postedAt } = parsed.data
  const added = await addPost({ network, url, author: values.author || null, title: body.split("\n")[0].slice(0, 90), text: body, postedAt: postedAt ? new Date(postedAt) : null, source: `Pasted by ${user.name}` })
  if (!added) return { error: "You already have this post, or its author asked not to be contacted.", values }
  await log(user, "post.add")
  redirect(`${PAGE}?view=waiting`)
}

export async function runFinderJob(f: FormData) {
  const user = await requireFinder()
  const name = f.get("job")
  const place = f.get("place")
  const area = isArea(place) ? place : "karachi"
  if (name === "stop") stopJob()
  else if (isJob(name) && (name === "reddit" || name === "shops" || isLeadAiConfigured()) && startJob(name, user.name, area)) await log(user, "job.start", undefined, { name, ...(place ? { place: area } : {}) })
  revalidatePath(PAGE)
  redirect(`${PAGE}?view=get`)
}

export async function saveFinderSender(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  if (!(await can(user, "settings", "WRITE"))) return { error: "Only people who manage settings can change this." }
  const from = text(f, "outreachFrom").toLowerCase()
  if (from && !z.email().safeParse(from).success) return { error: "That email address doesn't look right.", values: { outreachFrom: from } }
  await db.orgSettings.update({ where: { id: "org" }, data: { outreachFrom: from || null } })
  await log(user, "sender.update")
  revalidatePath(PAGE)
  const sender = await getSender(user.name)
  return { ok: true, message: `Saved. Outreach emails come from ${sender.from ?? "nobody yet"}.`, values: { outreachFrom: from } }
}
