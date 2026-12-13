import type { Prisma, ScoutLead } from "@/lib/generated/prisma/client"
import { COUNTRIES, isArea } from "@/lib/lead-finder/areas"
import { FILTER_KEYS } from "@/lib/lead-finder/filter-keys"
import { GOOD_SCORE } from "@/lib/lead-finder/rules"

/** The lists on the lead finder page. The Excel export uses the same ones, so a file always matches the screen. */
export const views: Record<string, { label: string; where: Prisma.ScoutLeadWhereInput; empty: [string, string] }> = {
  all: { label: "All leads", where: { stage: { not: "EXPIRED" } }, empty: ["No leads yet", "Get leads and they all appear here."] },
  review: { label: "To review", where: { stage: "ASSESSED", verdict: "CONTACT", score: { gte: GOOD_SCORE } }, empty: ["Nothing to review", "Get more leads and the good ones appear here with a draft."] },
  unsure: { label: "Unsure", where: { stage: "ASSESSED", verdict: "UNSURE" }, empty: ["No unsure leads", "When the AI can't decide about a lead, it lands here for you."] },
  approved: { label: "Approved", where: { stage: "APPROVED" }, empty: ["Nothing approved yet", "Approve a lead and it waits here, ready to send."] },
  sent: { label: "Sent", where: { stage: "CONTACTED" }, empty: ["Nothing sent yet", "Messages you send or mark as sent appear here."] },
  skipped: { label: "Skipped", where: { OR: [{ stage: "REJECTED" }, { stage: "ASSESSED", verdict: "SKIP" }, { stage: "ASSESSED", verdict: "CONTACT", score: { lt: GOOD_SCORE } }] }, empty: ["No skipped leads", "Leads you reject, or that score low, appear here."] },
  waiting: { label: "Waiting", where: { stage: "CHECKED" }, empty: ["Nothing is waiting", "Get more leads, or paste a post you found."] },
}

/** The list a lead is in now. Keep in step with `views`. A shop nobody has looked at yet counts as waiting. */
export function listOf({ stage, verdict, score }: Pick<ScoutLead, "stage" | "verdict" | "score">): string {
  if (stage === "APPROVED") return "approved"
  if (stage === "CONTACTED") return "sent"
  if (stage !== "ASSESSED") return stage === "REJECTED" ? "skipped" : "waiting"
  return verdict === "UNSURE" ? "unsure" : verdict === "CONTACT" && (score ?? 0) >= GOOD_SCORE ? "review" : "skipped"
}
/** The same in words, for the All leads tab and the Excel file. */
export const statusOf = (lead: Pick<ScoutLead, "stage" | "verdict" | "score">) => (lead.stage === "FOUND" ? "Not checked yet" : views[listOf(lead)].label)

export type Filters = Partial<Record<(typeof FILTER_KEYS)[number], string>>

/** Keeps only our own filters, from a page's address or a form. */
export function readFilters(get: (key: string) => unknown): Filters {
  const filters: Filters = {}
  for (const key of FILTER_KEYS) {
    const value = get(key)
    if (typeof value === "string" && value.trim()) filters[key] = value.trim().slice(0, 100)
  }
  return filters
}

export function filterWhere({ q, place, type, score }: Filters): Prisma.ScoutLeadWhereInput {
  const least = Number(score)
  return {
    ...(isArea(place) ? { area: place } : place && Object.hasOwn(COUNTRIES, place) ? { country: place } : {}),
    ...(type ? { category: type } : {}),
    ...(Number.isInteger(least) && least > 0 ? { score: { gte: least } } : {}),
    ...(q ? { OR: [{ name: { contains: q } }, { address: { contains: q } }, { contacts: { some: { value: { contains: q } } } }] } : {}),
  }
}

/** One list, narrowed by the filters, in the order the page shows it. */
export const listWhere = (view: string, filters: Filters): Prisma.ScoutLeadWhereInput => ({ AND: [views[view].where, filterWhere(filters)] })
export const listOrder: Prisma.ScoutLeadOrderByWithRelationInput[] = [{ score: "desc" }, { id: "asc" }]
