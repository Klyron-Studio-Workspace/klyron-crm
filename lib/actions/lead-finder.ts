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
import { draftLead, judgeLead } from "@/lib/lead-finder/judge"
import { getSender, sendFoundLead } from "@/lib/lead-finder/leads"
import { addLead, addNote, bulk, deleteLead, giveLead, moveLead, NETWORKS, OTHERS, saveMessage, setContacts, setMyScore, takeLead, undoDecision, updateDetails, workProblem, type DetailFields, type Network } from "@/lib/lead-finder/manage"
import { isSearchKind, startSearch, stopSearch } from "@/lib/lead-finder/searches"
import { isStatus, parseScore, STATUSES, statusOf } from "@/lib/lead-finder/status"

const PAGE = "/productivity/lead-finder"

async function requireFinder() {
  const user = await requireTeamUser()
  if (!(await can(user, "leads", "WRITE"))) throw new Error("You don't have permission to edit leads.")
  return user
}

// Browsers send textareas with \r\n, which would double the line breaks in the email.
const text = (f: FormData, key: string) => String(f.get(key) ?? "").replace(/\r\n?/g, "\n").trim()
const log = (user: CurrentUser, action: string, metadata?: Record<string, string>) => logEvent({ actor: userActor(user), action: `lead_finder.${action}`, metadata })

/** Every action answers the same way: a short message for the toast, or the problems. */
function answer(problems: string[], message: string): FormState {
  if (problems.length) return { error: problems.join(" ") }
  revalidatePath(PAGE)
  return { ok: true, message }
}

/** A page address inside the lead finder, from the form. Anything else falls back to the page itself. */
const backTo = (f: FormData) => {
  const back = text(f, "back")
  return back.startsWith(`${PAGE}?`) || back === PAGE ? back : PAGE
}
const withLead = (back: string, id: string, tab?: string) => {
  const url = new URL(back, "http://x")
  url.searchParams.set("lead", id)
  if (tab) url.searchParams.set("tab", tab)
  return `${url.pathname}?${url.searchParams}`
}

// ─── Adding ─────────────────────────────────────────────────────────────────

export async function addLeadAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const kind = text(f, "kind") === "POST" ? "POST" : "SHOP"
  const values = Object.fromEntries(["name", "category", "email", "phone", "website", "address", "place", "countryCode", "network", "url", "author", "text", "postedAt"].map((k) => [k, text(f, k)]))
  const network = (NETWORKS as readonly string[]).includes(values.network) ? (values.network as Network) : "other"
  const result = await addLead(user, kind === "POST"
    ? { kind, network, url: values.url, author: values.author, text: values.text, postedAt: values.postedAt }
    : { kind, name: values.name, category: values.category, email: values.email, phone: values.phone, website: values.website, address: values.address, place: values.place === "other" ? values.countryCode : values.place })
  if ("problems" in result) return { error: result.problems.join(" "), values: { ...values, kind } }
  if (f.get("judge") === "on" && isLeadAiConfigured()) await judgeLead(result.id, undefined, userActor(user)).catch(() => null)
  const lead = await db.scoutLead.findUnique({ where: { id: result.id }, select: { stage: true } })
  revalidatePath(PAGE)
  const status = lead ? statusOf(lead) : "new"
  redirect(withLead(PAGE, result.id, status === "expired" ? "new" : status))
}

// ─── One lead ───────────────────────────────────────────────────────────────

const DETAIL_KEYS = ["name", "category", "address", "website", "url", "author", "text", "postedAt", "place"] as const

export async function saveDetailsAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const fields: DetailFields = {}
  for (const key of DETAIL_KEYS) if (f.has(key)) fields[key] = text(f, key)
  return answer(await updateDetails(user, text(f, "id"), fields), "Details saved.")
}

export async function saveContactsAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const contacts = [
    ...f.getAll("email").map((v) => ({ kind: "EMAIL" as const, value: String(v) })),
    ...f.getAll("phone").map((v) => ({ kind: "PHONE" as const, value: String(v) })),
  ]
  return answer(await setContacts(user, text(f, "id"), contacts, text(f, "sendTo") || undefined), "Contacts saved.")
}

export async function moveLeadAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const to = text(f, "to")
  if (!isStatus(to)) return { error: "Pick where to move it." }
  return answer(await moveLead(user, text(f, "id"), to, { reason: text(f, "reason"), seenStage: text(f, "seenStage") || undefined }), `Moved to ${STATUSES[to].label}.`)
}

export async function saveScoreAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const score = parseScore(text(f, "score"))
  if (score === "invalid") return { error: "The score must be a whole number from 0 to 100.", values: { score: text(f, "score"), reason: text(f, "reason") } }
  return answer(await setMyScore(user, text(f, "id"), score, text(f, "reason")), score === null ? "Your score was removed." : "Score saved.")
}

export async function saveMessageAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const id = text(f, "id")
  const problems = await saveMessage(user, id, text(f, "subject"), text(f, "body"))
  if (problems.length || f.get("do") !== "approve") return answer(problems, "Message saved.")
  return answer(await moveLead(user, id, "approved"), "Approved. It's under Approved, ready to send.")
}

export async function addNoteAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  return answer(await addNote(user, text(f, "id"), text(f, "note")), "Note added.")
}

export async function deleteLeadAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const problems = await deleteLead(user, text(f, "id"))
  if (problems.length) return { error: problems.join(" ") }
  revalidatePath(PAGE)
  const url = new URL(backTo(f), "http://x")
  url.searchParams.delete("lead")
  redirect(`${url.pathname}?${url.searchParams}`)
}

const noAi = "The AI isn't set up on this server (GROQ_API_KEY is missing)."
const aiFailed = (error: unknown) => {
  const why = error instanceof Error ? error.message : String(error)
  return /tokens per day|requests per day/i.test(why) ? "Today's free AI allowance is used up. Try again in a few hours." : `The AI didn't answer: ${why.slice(0, 200)}`
}

export async function judgeOneAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  if (!isLeadAiConfigured()) return { error: noAi }
  const no = await workProblem(user, text(f, "id"))
  if (no) return { error: no }
  try {
    const result = await judgeLead(text(f, "id"), undefined, userActor(user))
    return result.saved ? answer([], `AI says ${result.verdict}, ${result.score} out of 100.`) : { error: `The AI's answer didn't pass the checks, so nothing changed. ${result.why}` }
  } catch (error) {
    return { error: aiFailed(error) }
  }
}

export async function draftOneAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  if (!isLeadAiConfigured()) return { error: noAi }
  const no = await workProblem(user, text(f, "id"))
  if (no) return { error: no }
  try {
    const result = await draftLead(text(f, "id"), undefined, userActor(user))
    return result.saved ? answer([], "The AI wrote a message. Check it before approving.") : { error: `The AI's draft didn't pass the checks, so nothing changed. ${result.why}` }
  } catch (error) {
    return { error: aiFailed(error) }
  }
}

/** Sends one approved email. The person has confirmed it in the browser. */
export async function emailFoundLead(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const id = text(f, "id")
  const no = await workProblem(user, id)
  if (no) return { error: no }
  const problems = await sendFoundLead(id, user.name)
  if (problems.length) return { error: problems.join(" ") }
  await logEvent({ actor: userActor(user), action: "lead_finder.email", entity: { type: "scout_lead", id } })
  return answer([], "Sent. It's under Sent now.")
}

export async function undoFoundLead(f: FormData) {
  const user = await requireFinder()
  const id = text(f, "id")
  await undoDecision(user, id)
  revalidatePath(PAGE)
  redirect(withLead(backTo(f), id))
}

// ─── Many leads ─────────────────────────────────────────────────────────────

const plural = (n: number) => `${n} lead${n === 1 ? "" : "s"}`

export async function bulkAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const ids = text(f, "ids").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200)
  if (!ids.length) return { error: "Tick some leads first." }
  const what = text(f, "do")
  let result: Awaited<ReturnType<typeof bulk>>
  let verb: string
  if (what === "move") {
    const to = text(f, "to")
    if (!isStatus(to) || to === "never") return { error: "Pick where to move them." }
    result = await bulk(ids, (id) => moveLead(user, id, to, { reason: text(f, "reason") }))
    verb = `Moved ${plural(result.done)} to ${STATUSES[to].label}`
  } else if (what === "delete") {
    result = await bulk(ids, (id) => deleteLead(user, id))
    verb = `Deleted ${plural(result.done)}`
  } else if (what === "judge") {
    if (!isLeadAiConfigured()) return { error: noAi }
    if (ids.length > 20) return { error: "Judge at most 20 at a time, so the free AI allowance lasts. Use Find leads for bigger batches." }
    result = await bulk(ids, async (id) => {
      const no = await workProblem(user, id)
      if (no) return [no]
      try {
        const r = await judgeLead(id, undefined, userActor(user))
        return r.saved ? [] : ["The AI's answer didn't pass the checks"]
      } catch (error) {
        return [aiFailed(error)]
      }
    })
    verb = `Judged ${plural(result.done)}`
  } else return { error: "Unknown action." }
  revalidatePath(PAGE)
  const failed = result.failed.map((x) => (x.reason === OTHERS ? `${x.count} ${x.count === 1 ? "belongs" : "belong"} to someone else` : `${x.count} couldn't: ${x.reason.replace(/\.$/, "")}`)).join(". ")
  return result.done ? { ok: true, message: `${verb}.${failed ? ` ${failed}.` : ""}` } : { error: failed || "Nothing changed." }
}

// ─── Jobs and settings ──────────────────────────────────────────────────────

/** Starts the person's own search. Problems come back as a toast. */
export async function startSearchAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const kind = f.get("kind")
  const place = f.get("place")
  if (!isSearchKind(kind)) return { error: "Unknown search." }
  return answer(await startSearch(user, kind, isArea(place) ? place : undefined), "Your search started. It runs in the background; you can keep working.")
}

export async function stopSearchAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  return answer(await stopSearch(user, text(f, "id")), "Stopped.")
}

// ─── Owners ─────────────────────────────────────────────────────────────────

export async function takeLeadAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  return answer(await takeLead(user, text(f, "id")), "It's yours now.")
}

export async function giveLeadAction(_: FormState, f: FormData): Promise<FormState> {
  const user = await requireFinder()
  const to = await db.user.findUnique({ where: { id: text(f, "to") }, select: { name: true } })
  return answer(await giveLead(user, text(f, "id"), text(f, "to")), `Handed to ${to?.name ?? "them"}.`)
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
