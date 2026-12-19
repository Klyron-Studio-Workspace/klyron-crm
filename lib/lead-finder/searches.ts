import "server-only"

import { logEvent, userActor } from "@/lib/audit"
import type { CurrentUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import type { ScoutSearch, ScoutSearchKind } from "@/lib/generated/prisma/client"
import { AREAS, isArea, type AreaKey } from "@/lib/lead-finder/areas"
import { checkShops, claimShops, getShopList, judgeWaiting, searchReddit, type Run } from "@/lib/lead-finder/jobs"
import { LOG_LINES, nextState, startProblem } from "@/lib/lead-finder/search-rules"
import { isLeadAiConfigured } from "@/lib/leads/ai"

/**
 * Each person's lead finder search, saved in scout_search and run inside this process
 * (the CRM runs as one process: deploy/ecosystem.config.cjs). Searches of different people run side by side;
 * shops are claimed one search at a time (jobs.ts), and running searches carry on after a restart.
 */

export type SearchKind = "shops" | "reddit" | "judge"
export const SEARCH_KINDS: Record<SearchKind, ScoutSearchKind> = { shops: "SHOPS", reddit: "REDDIT", judge: "JUDGE" }
export const isSearchKind = (s: unknown): s is SearchKind => typeof s === "string" && Object.hasOwn(SEARCH_KINDS, s)

type Counts = Record<string, { label: string; n: number }>
const ACTIVE = ["RUNNING", "PAUSED"] as const
const isBoss = (user: CurrentUser) => user.role === "OWNER" || user.role === "ADMIN"
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** What a search is about, in a few words. */
export const searchLabel = (s: { kind: ScoutSearchKind; area: string | null }) =>
  s.kind === "SHOPS" ? (isArea(s.area) ? AREAS[s.area].label : "shops") : s.kind === "REDDIT" ? "Reddit" : "judging new leads"

// Searches running in this process, by id. Kept on globalThis so a dev reload doesn't start them twice.
const memory = globalThis as unknown as { leadFinderRuns?: Map<string, AbortController>; leadFinderStarting?: Set<string> }
const live = (memory.leadFinderRuns ??= new Map())
const starting = (memory.leadFinderStarting ??= new Set())

const releaseClaims = (searchId: string) => db.scoutLead.updateMany({ where: { claimedBy: searchId }, data: { claimedBy: null } })

// ─── Starting and stopping ──────────────────────────────────────────────────

/** Starts the person's search. Returns the problems, or none. */
export async function startSearch(user: CurrentUser, kind: SearchKind, area?: AreaKey): Promise<string[]> {
  if (kind !== "reddit" && !isLeadAiConfigured()) return ["The AI isn't set up on this server (GROQ_API_KEY), so it can't judge."]
  if (kind === "shops" && !area) return ["Pick a city."]
  // A double click must not start two: one start at a time per person.
  if (starting.has(user.id)) return ["Your search is already starting."]
  starting.add(user.id)
  try {
    const active = await db.scoutSearch.findMany({ where: { ownerId: user.id, state: { in: [...ACTIVE] } }, select: { kind: true, area: true } })
    const problem = startProblem(active.map((s) => ({ label: searchLabel(s) })))
    if (problem) return [problem]
    const search = await db.scoutSearch.create({ data: { ownerId: user.id, kind: SEARCH_KINDS[kind], area: kind === "shops" ? area : null, counts: {}, log: [] } })
    await logEvent({ actor: userActor(user), action: "lead_finder.search.start", metadata: { kind, ...(area && kind === "shops" ? { place: area } : {}) } })
    launch(search, user.name)
    return []
  } finally {
    starting.delete(user.id)
  }
}

/** Stops a search. Its owner may stop it; so may Owners and Admins. */
export async function stopSearch(user: CurrentUser, id: string): Promise<string[]> {
  const search = await db.scoutSearch.findUnique({ where: { id }, select: { ownerId: true, state: true } })
  if (!search || !(ACTIVE as readonly string[]).includes(search.state)) return ["That search isn't running."]
  if (search.ownerId !== user.id && !isBoss(user)) return ["Only its owner, or an Owner or Admin, can stop someone's search."]
  await db.scoutSearch.update({ where: { id }, data: { state: "STOPPED", endedAt: new Date(), doing: `Stopped by ${user.name}`, retryAt: null } })
  live.get(id)?.abort()
  live.delete(id)
  await releaseClaims(id)
  await logEvent({ actor: userActor(user), action: "lead_finder.search.stop", metadata: { search: id } })
  return []
}

// ─── Reading ────────────────────────────────────────────────────────────────

export type SearchView = { id: string; ownerId: string; ownerName: string; label: string; state: ScoutSearch["state"]; doing: string; counts: Counts; log: string[]; retryAt: Date | null; startedAt: Date; endedAt: Date | null }

const view = (s: ScoutSearch & { owner: { name: string } }): SearchView => ({
  id: s.id, ownerId: s.ownerId, ownerName: s.owner.name, label: searchLabel(s), state: s.state, doing: s.doing,
  counts: (s.counts ?? {}) as Counts, log: (s.log ?? []) as string[], retryAt: s.retryAt, startedAt: s.startedAt, endedAt: s.endedAt,
})

/** Every running or paused search, the team's included. */
export const activeSearches = async () =>
  (await db.scoutSearch.findMany({ where: { state: { in: [...ACTIVE] } }, orderBy: { startedAt: "asc" }, include: { owner: { select: { name: true } } } })).map(view)

/** The person's most recent search, running or not. */
export async function latestSearchOf(userId: string) {
  const s = await db.scoutSearch.findFirst({ where: { ownerId: userId }, orderBy: { startedAt: "desc" }, include: { owner: { select: { name: true } } } })
  return s ? view(s) : null
}

/** Ended in the last 12 hours, so the person still sees how their search ended. */
export const endedLately = (s: SearchView) => Boolean(s.endedAt && Date.now() - s.endedAt.getTime() < 12 * 3600_000)

// ─── Running ────────────────────────────────────────────────────────────────

function launch(search: ScoutSearch, ownerName: string) {
  if (live.has(search.id)) return
  const abort = new AbortController()
  live.set(search.id, abort)
  void drive(search, ownerName, abort).finally(() => { if (live.get(search.id) === abort) live.delete(search.id) })
}

async function drive(search: ScoutSearch, ownerName: string, abort: AbortController) {
  const counts = { ...((search.counts ?? {}) as Counts) }
  let log = [...((search.log ?? []) as string[])]
  let doing = search.doing
  let failures = search.failures
  const run: Run = {
    id: search.id, ownerId: search.ownerId, ownerName, signal: abort.signal,
    say: (line) => { log = [...log, line].slice(-LOG_LINES) },
    add: (key, label, n = 1) => { counts[key] = { label, n: (counts[key]?.n ?? 0) + n } },
    count: (key) => counts[key]?.n ?? 0,
    doing: (text) => { doing = text.slice(0, 255) },
    // Only while the search is still running, so a Stop pressed meanwhile isn't overwritten.
    save: async () => { await db.scoutSearch.updateMany({ where: { id: search.id, state: "RUNNING" }, data: { counts, log, doing } }) },
    webOk: async () => { if (failures) { failures = 0; await db.scoutSearch.updateMany({ where: { id: search.id, state: "RUNNING" }, data: { failures: 0 } }) } },
  }
  try {
    const summary = await STEPS[search.kind](run, search.area)
    if (abort.signal.aborted) return
    await db.scoutSearch.updateMany({ where: { id: search.id, state: "RUNNING" }, data: { state: "DONE", endedAt: new Date(), counts, log, doing: summary } })
  } catch (error) {
    if (abort.signal.aborted) return
    const why = messageOf(error)
    const next = nextState(why, failures)
    run.say(why)
    await db.scoutSearch.updateMany({
      where: { id: search.id, state: "RUNNING" },
      data: { state: next.state, doing: next.doing, failures: next.failures, counts, log, retryAt: next.state === "PAUSED" ? new Date(Date.now() + next.minutes * 60_000) : null, endedAt: next.state === "FAILED" ? new Date() : null },
    })
    if (next.state === "FAILED") console.error(`[lead finder] search ${search.id} failed:`, error)
  } finally {
    // Paused, finished or failed: whatever it still held goes back for others.
    await releaseClaims(search.id)
  }
}

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

/** Each kind of search, start to finish. Returns the line shown when it's done. */
const STEPS: Record<ScoutSearchKind, (run: Run, area: string | null) => Promise<string>> = {
  SHOPS: async (run, area) => {
    if (!isArea(area)) throw new Error("This search has no city.")
    const label = AREAS[area].label
    let pulled = false
    for (;;) {
      run.signal.throwIfAborted()
      let shops = await claimShops(run.id, area)
      if (!shops.length && !pulled) {
        pulled = true
        if (await getShopList(run, area)) shops = await claimShops(run.id, area)
      }
      if (!shops.length) break
      await checkShops(run, area, shops)
      await judgeWaiting(run, area)
    }
    await judgeWaiting(run, area)
    return `Finished: ${label} used up. ${many(run.count("checked"), "shop")} checked, ${run.count("good")} worth contacting.`
  },
  REDDIT: async (run) => {
    await searchReddit(run)
    return `Finished: ${many(run.count("posts"), "new post")} from Reddit.`
  },
  JUDGE: async (run) => {
    await judgeWaiting(run)
    return `Finished: ${many(run.count("judged"), "lead")} judged, ${run.count("good")} worth contacting.`
  },
}

// ─── Restarts and pauses ────────────────────────────────────────────────────

/** On server start: nothing runs yet, so every claim is stale. Release them, then carry on every running search. */
export async function resumeSearches() {
  await db.scoutLead.updateMany({ where: { claimedBy: { not: null } }, data: { claimedBy: null } })
  await tickSearches()
}

/** Every minute: wakes paused searches whose time has come, and runs any running search this process isn't running. */
export async function tickSearches() {
  await db.scoutSearch.updateMany({ where: { state: "PAUSED", retryAt: { lte: new Date() } }, data: { state: "RUNNING", retryAt: null, doing: "Carrying on" } })
  const running = await db.scoutSearch.findMany({ where: { state: "RUNNING" }, include: { owner: { select: { name: true } } } })
  for (const s of running) if (!live.has(s.id)) launch(s, s.owner.name)
}
