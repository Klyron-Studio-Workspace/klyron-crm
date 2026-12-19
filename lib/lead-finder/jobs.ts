import "server-only"

import { logEvent, systemActor } from "@/lib/audit"
import { db } from "@/lib/db"
import { AREAS, COUNTRIES, type AreaKey } from "@/lib/lead-finder/areas"
import { emailDomain, nameTokens, ownDomain, ownsSite } from "@/lib/lead-finder/contact"
import { judgeLead } from "@/lib/lead-finder/judge"
import { addPost, addShop, waitingLeads } from "@/lib/lead-finder/leads"
import { ageDays, GOOD_SCORE } from "@/lib/lead-finder/rules"
import { isMinuteLimit, WEB_DOWN } from "@/lib/lead-finder/search-rules"
import { webSearch, type SearchItem } from "@/lib/lead-finder/search"
import { pullShops } from "@/lib/lead-finder/shops"
import { domainGone, readSite, type SitePage } from "@/lib/lead-finder/site"
import { dayKey } from "@/lib/format"

/**
 * The work a search does, one step at a time. searches.ts runs them for one person's search;
 * each step touches only the shops that search claimed and the leads its owner owns.
 */

/** Shops checked, and leads judged, per round. */
export const BATCH = 20

/** One running search, as the steps see it. */
export type Run = {
  id: string
  ownerId: string
  ownerName: string
  signal: AbortSignal
  say: (line: string) => void
  add: (key: string, label: string, n?: number) => void
  count: (key: string) => number
  doing: (text: string) => void
  /** Writes counts, log and `doing` to the database. */
  save: () => Promise<void>
  /** A web search answered, so earlier failures no longer count. */
  webOk: () => Promise<void>
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

// ─── Shared AI limiter: at most 2 AI calls at once across every search ─────────

const AI_AT_ONCE = 2
const ai = globalThis as unknown as { leadFinderAi?: { active: number; queue: (() => void)[] } }
const gate = (ai.leadFinderAi ??= { active: 0, queue: [] })

async function withAi<T>(fn: () => Promise<T>): Promise<T> {
  while (gate.active >= AI_AT_ONCE) await new Promise<void>((resolve) => gate.queue.push(resolve))
  gate.active++
  try {
    return await fn()
  } finally {
    gate.active--
    gate.queue.shift()?.()
  }
}

/** Judges one lead, waiting out short per-minute limits (up to 3 tries). A daily limit is thrown to the runner. */
async function judgeOne(run: Run, id: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await withAi(() => judgeLead(id, run.signal))
    } catch (error) {
      run.signal.throwIfAborted()
      if (attempt >= 3 || !isMinuteLimit(messageOf(error))) throw error
      await pause(20_000 * attempt)
    }
  }
}

// ─── Shops ──────────────────────────────────────────────────────────────────

/** A city's shop list is downloaded by one search at a time; a second search of the same city waits for it. */
const locks = globalThis as unknown as { leadFinderCityLocks?: Map<string, Promise<unknown>> }
const cityLocks = (locks.leadFinderCityLocks ??= new Map())

const freeShops = (area: AreaKey) => ({ kind: "SHOP" as const, stage: "FOUND" as const, area, claimedBy: null, ownerId: null })

/** Downloads the city's shops if none are left to check. Returns false when there still are none. */
export async function getShopList(run: Run, area: AreaKey): Promise<boolean> {
  const busy = cityLocks.get(area)
  if (busy) {
    run.doing(`Waiting for another search to finish getting the ${AREAS[area].label} shop list`)
    await run.save()
    await busy.catch(() => undefined)
    if (await db.scoutLead.count({ where: freeShops(area) })) return true
  }
  const work = pullCity(run, area)
  cityLocks.set(area, work)
  try {
    await work
  } finally {
    if (cityLocks.get(area) === work) cityLocks.delete(area)
  }
  return (await db.scoutLead.count({ where: freeShops(area) })) > 0
}

async function pullCity(run: Run, area: AreaKey) {
  const { label, country } = AREAS[area]
  run.doing(`Getting ${label} shops from open map data${country === "GB" ? " and checking them against the UK company register" : ""}. This can take several minutes`)
  await run.save()
  const { release, shops } = await pullShops(area, run.signal)
  run.add("shops", "new shops", 0)
  let added = 0
  for (const shop of shops) {
    run.signal.throwIfAborted()
    if ((await addShop(shop, `Overture Maps ${release}`)) === "added") added++
  }
  run.add("shops", "new shops", added)
  if (added) await logEvent({ actor: systemActor, action: "lead_finder.found", metadata: { place: label, shops: added, startedBy: run.ownerName } })
  run.say(`${shops.length} ${label} shops in the list have an email${country === "GB" ? " and are active limited companies" : " and no website"}. ${added} were new.`)
  await run.save()
}

/** Claims up to BATCH unchecked shops in one database step each round; another search can't take them. */
export async function claimShops(searchId: string, area: AreaKey, take = BATCH) {
  for (let tries = 0; tries < 3; tries++) {
    const free = await db.scoutLead.findMany({ where: freeShops(area), orderBy: [{ website: "asc" }, { confidence: "desc" }] /* shops without a website first */, take, select: { id: true } })
    if (!free.length) return []
    await db.scoutLead.updateMany({ where: { id: { in: free.map((f) => f.id) }, ...freeShops(area) }, data: { claimedBy: searchId } })
    const mine = await db.scoutLead.findMany({ where: { claimedBy: searchId, stage: "FOUND" }, include: { contacts: true } })
    if (mine.length) return mine
    // Another search took them all between the two steps: look again.
  }
  return []
}

/** Checks the claimed shops for a website. Each checked shop becomes the search owner's lead. */
export async function checkShops(run: Run, area: AreaKey, shops: Awaited<ReturnType<typeof claimShops>>) {
  run.doing("Checking which shops already have a website")
  await run.save()
  run.add("checked", "shops checked", 0)
  for (const shop of shops) {
    run.signal.throwIfAborted()
    const phones = shop.contacts.filter((c) => c.kind === "PHONE").map((c) => c.value)
    const emails: string[] = []
    for (const { id, kind, value } of shop.contacts) {
      if (kind !== "EMAIL") continue
      const domain = emailDomain(value)
      if (domain && (await domainGone(domain))) await db.scoutContact.delete({ where: { id } })
      else emails.push(value)
    }
    let results: SearchItem[]
    try {
      results = (await webSearch(`${shop.name} ${shop.category.replaceAll("_", " ")} ${AREAS[area].label} ${COUNTRIES[AREAS[area].country]}`, 6, run.signal))
        .filter((r) => r.url && !/linkedin\.com\/in\//.test(r.url)) // people's profiles aren't ours to collect
    } catch (error) {
      run.signal.throwIfAborted()
      throw new Error(`${WEB_DOWN}: ${messageOf(error)}`)
    }
    await run.webOk()
    const tokens = nameTokens(shop.name)
    const listed = shop.website && ownDomain(shop.website)
    const candidates = new Map<string, string>()
    if (listed && shop.website) candidates.set(listed, shop.website)
    for (const d of emails.map(emailDomain)) if (d && !candidates.has(d)) candidates.set(d, `https://${d}`)
    // Result links first, then any site a directory listing names in its text.
    const named = results.flatMap((r) => r.text.match(/\b(?:https?:\/\/|www\.)[a-z0-9.-]+\.[a-z]{2,}/gi) ?? [])
    for (const u of [...results.map((r) => r.url!), ...named.map((n) => n.replace(/^www\./i, "http://www."))]) {
      const d = ownDomain(u)
      if (d && URL.canParse(u) && tokens.some((t) => d.replace(/[^a-z0-9]/g, "").includes(t)) && !candidates.has(d)) candidates.set(d, new URL(u).origin)
    }
    let site: { domain: string; pages: SitePage[] } | null = null
    const notes: string[] = []
    for (const [domain, url] of [...candidates].slice(0, 3)) {
      const r = await readSite(url)
      if (!r.ok) notes.push(`Possible website ${domain} could not be opened: ${r.why}.`)
      else if (domain === listed || r.pages.some((p) => ownsSite({ name: shop.name, phones, emails }, p))) { site = { domain, pages: r.pages }; break }
      else notes.push(`Possible website ${domain} opened, but nothing on it matched this shop's phone, email or full name.`)
    }
    const today = dayKey(new Date())
    const record = [
      `Name: ${shop.name}`, `Type: ${shop.category.replaceAll("_", " ")}`, `Address: ${shop.address}`, ...(shop.company ? [`Active on the UK company register, number ${shop.company}`] : []),
      `Website listed in ${shop.source}: ${listed ?? "none"}`, `Social page listed: ${shop.url ?? "none"}`,
      `Own website found by us on ${today}: ${site?.domain ?? "none"}`, ...notes,
    ].join("\n")
    const search = results.map((r) => `${r.title ?? ""}\n${r.url}\n${r.text.replace(/\s+/g, " ").slice(0, 400)}`).join("\n\n")
    const found = new Set(site?.pages.flatMap((p) => p.emails.slice(0, 3)))
    await db.$transaction([
      // A shop half-checked before a restart is checked again from scratch, so its pages aren't doubled.
      db.scoutPage.deleteMany({ where: { leadId: shop.id } }),
      db.scoutPage.createMany({ data: [
        { leadId: shop.id, kind: "RECORD", url: "our own check", text: record },
        ...(search ? [{ leadId: shop.id, kind: "SEARCH" as const, url: "web search", text: search }] : []),
        ...(site?.pages ?? []).map((p) => ({ leadId: shop.id, kind: "SITE" as const, url: p.url, text: `Title: ${p.title}\n${p.facts.join("\n")}\n\n${p.text.slice(0, 6000)}` })),
      ] }),
      db.scoutContact.createMany({ data: [...found].map((value) => ({ leadId: shop.id, kind: "EMAIL" as const, value, source: site!.domain })), skipDuplicates: true }),
      db.scoutLead.update({ where: { id: shop.id }, data: { stage: "CHECKED", checkedAt: new Date(), website: site?.pages[0].url ?? shop.website, domain: site?.domain ?? listed, ownerId: run.ownerId, claimedBy: null } }),
    ])
    run.add("checked", "shops checked")
    run.say(`${shop.name}: ${site ? `has a website, ${site.domain}` : listed ? `lists ${listed}, which we couldn't open` : "no website found"}`)
    await run.save()
  }
}

/** Judges the owner's leads the AI hasn't seen, BATCH at a time, until none are left. Only one city's when `area` is given. */
export async function judgeWaiting(run: Run, area?: AreaKey) {
  run.add("judged", "leads judged", 0)
  run.add("good", "worth contacting", 0)
  const skipped = new Set<string>()
  for (;;) {
    const waiting = (await waitingLeads(BATCH + skipped.size, { area, ownerId: run.ownerId })).filter((l) => !skipped.has(l.id)).slice(0, BATCH)
    if (!waiting.length) return
    run.doing("Judging leads and writing drafts")
    await run.save()
    for (const { id, name } of waiting) {
      run.signal.throwIfAborted()
      const result = await judgeOne(run, id)
      if (!result.saved) { skipped.add(id); run.say(`${name}: left waiting. ${result.why}`); continue }
      run.add("judged", "leads judged")
      if (result.verdict === "contact" && result.score >= GOOD_SCORE) run.add("good", "worth contacting")
      run.say(`${name}: ${result.verdict}, ${result.score} out of 100`)
      await run.save()
    }
  }
}

// ─── Reddit ─────────────────────────────────────────────────────────────────

const MAX_POST_AGE = 60 // days. The free search runs weeks behind, so a shorter limit finds nothing.
/** Obvious adverts from other developers. The AI sorts out the rest. */
const ADVERT = /\[?for hire\]?|\bI('| a)?m a (web|full|shopify|wordpress|freelance)|\bI('|wi)?ll build|\boffering\b|\$\d+\/hr/i
const REDDIT_SEARCHES = [
  "[Hiring] web developer for my business website", "looking for a web designer for my small business", "need Shopify or WooCommerce developer for my store",
  "need custom software or app developer for my business", "looking for someone to rebuild our company website", "Pakistan business looking for website developer",
  "need JazzCash or Easypaisa payment integration for my website", "UK small business looking for website developer",
]

/** Public Reddit posts from people hiring. New posts belong to the search's owner. */
export async function searchReddit(run: Run) {
  run.doing("Searching public Reddit posts")
  await run.save()
  run.add("posts", "new posts", 0)
  const month = new Date().toLocaleDateString("en-GB", { month: "long", year: "numeric" })
  let failed = 0, seen = 0, old = 0, adverts = 0, added = 0
  for (const query of REDDIT_SEARCHES) {
    run.signal.throwIfAborted()
    try {
      for (const i of await webSearch(`(${query} ${month}) (site:reddit.com/r/)`, 25, run.signal)) {
        const age = ageDays(i.publishedAt)
        if (!i.url || !i.title || !/^https:\/\/(\w+\.)?reddit\.com\/r\//.test(i.url)) continue
        seen++
        if (age === null || age > MAX_POST_AGE) { old++; continue }
        if (ADVERT.test(i.title) && !/\bhiring\b/i.test(i.title)) { adverts++; continue }
        if (await addPost({ network: "reddit", url: i.url, author: i.author, title: i.title, text: i.text, postedAt: i.publishedAt, source: "Public web search" }, { ownerId: run.ownerId })) { added++; run.add("posts", "new posts") }
      }
    } catch (error) {
      run.signal.throwIfAborted()
      failed++
      run.say(`"${query}" failed: ${messageOf(error)}`)
    }
    await run.save()
    await pause(2000)
  }
  if (added) await logEvent({ actor: systemActor, action: "lead_finder.found", metadata: { network: "reddit", posts: added, startedBy: run.ownerName } })
  run.say(`${seen} results: ${old} older than ${MAX_POST_AGE} days or undated, ${adverts} adverts from other developers. Posts you already have aren't added again.`)
  if (failed === REDDIT_SEARCHES.length) throw new Error(`${WEB_DOWN}: none of the Reddit searches worked.`)
}
