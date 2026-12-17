import type { Prisma } from "@/lib/generated/prisma/client"
import { COUNTRIES, isArea } from "@/lib/lead-finder/areas"
import { FILTER_KEYS } from "@/lib/lead-finder/filter-keys"
import { isStatus, STATUSES, type Status } from "@/lib/lead-finder/status"

/** The tabs: every status, plus All. The page, its counts, the Excel file and the MCP tools all use these, so they always agree. */
export type Tab = Status | "all"
export const isTab = (value: unknown): value is Tab => value === "all" || isStatus(value)

export function tabWhere(tab: Tab): Prisma.ScoutLeadWhereInput {
  return tab === "all" ? { stage: { not: "EXPIRED" } } : { stage: { in: STATUSES[tab].stages } }
}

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


/** Whose leads: mine (the default), everyone, unassigned, or one person's id. */
export type Who = "mine" | "everyone" | "unassigned" | (string & {})
export const whoOf = (filters: Filters): Who => filters.who || "mine"

/** `me` is the person looking. Without one (no signed-in person), every owner is shown. */
export function filterWhere({ who, q, place, type, score, ai, source }: Filters, me?: string): Prisma.ScoutLeadWhereInput {
  const least = Number(score)
  const and: Prisma.ScoutLeadWhereInput[] = []
  const scope = who || "mine"
  if (scope === "unassigned") and.push({ ownerId: null })
  else if (scope === "mine") { if (me) and.push({ ownerId: me }) }
  else if (scope !== "everyone") and.push({ ownerId: scope })
  if (isArea(place)) and.push({ area: place })
  else if (place && Object.hasOwn(COUNTRIES, place)) and.push({ country: place })
  if (type) and.push({ category: type })
  if (Number.isInteger(least) && least > 0) and.push({ shownScore: { gte: least } })
  if (ai === "contact" || ai === "unsure" || ai === "skip") and.push({ verdict: ai.toUpperCase() as "CONTACT" | "UNSURE" | "SKIP" })
  else if (ai === "none") and.push({ verdict: null })
  if (source === "map") and.push({ source: { startsWith: "Overture" } })
  else if (source === "reddit") and.push({ kind: "POST", category: "reddit", addedById: null })
  else if (source === "hand") and.push({ addedById: { not: null } })
  if (q) and.push({ OR: [{ name: { contains: q } }, { address: { contains: q } }, { notes: { contains: q } }, { contacts: { some: { value: { contains: q } } } }] })
  return and.length ? { AND: and } : {}
}

/** One tab, narrowed by the filters. */
export const listWhere = (tab: Tab, filters: Filters, me?: string): Prisma.ScoutLeadWhereInput => ({ AND: [tabWhere(tab), filterWhere(filters, me)] })

export const SORTS = { score: "Score", name: "Name", found: "Found" } as const
export type SortKey = keyof typeof SORTS
export type Sort = { key: SortKey; dir: "asc" | "desc" }

export function readSort(key: unknown, dir: unknown): Sort {
  const k: SortKey = typeof key === "string" && Object.hasOwn(SORTS, key) ? (key as SortKey) : "score"
  return { key: k, dir: dir === "asc" || dir === "desc" ? dir : k === "name" ? "asc" : "desc" }
}

/** Score sorts by a person's score where there is one, then the AI's. Unscored leads go last. */
export function orderOf({ key, dir }: Sort): Prisma.ScoutLeadOrderByWithRelationInput[] {
  const tail: Prisma.ScoutLeadOrderByWithRelationInput[] = [{ foundAt: "desc" }, { id: "asc" }]
  if (key === "name") return [{ name: dir }, ...tail]
  if (key === "found") return [{ foundAt: dir }, { id: "asc" }]
  return [{ shownScore: { sort: dir, nulls: "last" } }, ...tail]
}

export const PAGE_SIZE = 50
