import "server-only"

import { logEvent, systemActor } from "@/lib/audit"
import { db } from "@/lib/db"
import { AREAS, COUNTRIES, type AreaKey } from "@/lib/lead-finder/areas"
import { emailDomain, nameTokens, ownDomain, ownsSite } from "@/lib/lead-finder/contact"
import { judgeLead } from "@/lib/lead-finder/judge"
import { addPost, addShop, waitingLeads, waitingWhere } from "@/lib/lead-finder/leads"
import { ageDays, GOOD_SCORE } from "@/lib/lead-finder/rules"
import { webSearch, type SearchItem } from "@/lib/lead-finder/search"
import { pullShops } from "@/lib/lead-finder/shops"
import { domainGone, readSite, type SitePage } from "@/lib/lead-finder/site"
import { dayKey } from "@/lib/format"

/** Shops checked, and leads judged, per run. */
export const BATCH = 20

type Count = { label: string; n: number }
export type Job = { name: JobName; doing: string; startedBy: string; area: AreaKey; state: "running" | "done" | "failed" | "stopped"; log: string[]; counts: Record<string, Count>; abort: AbortController }
type Step = (job: Job) => Promise<void>

const say = (job: Job, line: string) => { job.log = [...job.log, line].slice(-200) }
const add = (job: Job, key: string, label: string, n = 1) => { job.counts[key] = { label, n: (job.counts[key]?.n ?? 0) + n } }
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const findShops: Step = async (job) => {
  const { label, country } = AREAS[job.area]
  job.doing = `Getting ${label} shops from open map data${country === "GB" ? " and checking them against the UK company register" : ""}. This can take several minutes`
  const { release, shops } = await pullShops(job.area, job.abort.signal)
  add(job, "shops", "new shops", 0)
  for (const shop of shops) {
    job.abort.signal.throwIfAborted()
    if ((await addShop(shop, `Overture Maps ${release}`)) === "added") add(job, "shops", "new shops")
  }
  if (job.counts.shops.n) await logEvent({ actor: systemActor, action: "lead_finder.found", metadata: { place: label, shops: job.counts.shops.n, startedBy: job.startedBy } })
  say(job, `${shops.length} ${label} shops in the list have an email${country === "GB" ? " and are active limited companies" : " and no website"}.`)
}

const checkShops: Step = async (job) => {
  job.doing = "Checking which shops already have a website"
  const shops = await db.scoutLead.findMany({ where: { kind: "SHOP", stage: "FOUND", area: job.area }, orderBy: [{ website: "asc" }, { confidence: "desc" }] /* the database puts shops without a website first */, take: BATCH, include: { contacts: true } })
  add(job, "checked", "shops checked", 0)
  if (!shops.length) say(job, `There are no new ${AREAS[job.area].label} shops left to check. Pick another place.`)
  for (const shop of shops) {
    job.abort.signal.throwIfAborted()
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
      results = (await webSearch(`${shop.name} ${shop.category.replaceAll("_", " ")} ${AREAS[job.area].label} ${COUNTRIES[AREAS[job.area].country]}`, 6, job.abort.signal))
        .filter((r) => r.url && !/linkedin\.com\/in\//.test(r.url)) // people's profiles aren't ours to collect
    } catch (error) {
      job.abort.signal.throwIfAborted()
      const why = `Web search stopped working, so the rest stay in the list for later: ${messageOf(error)}`
      // What's already checked can still be judged.
      if (!(await waitingLeads(1, job.area)).length) throw new Error(why)
      return say(job, why)
    }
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
      db.scoutPage.createMany({ data: [
        { leadId: shop.id, kind: "RECORD", url: "our own check", text: record },
        ...(search ? [{ leadId: shop.id, kind: "SEARCH" as const, url: "web search", text: search }] : []),
        ...(site?.pages ?? []).map((p) => ({ leadId: shop.id, kind: "SITE" as const, url: p.url, text: `Title: ${p.title}\n${p.facts.join("\n")}\n\n${p.text.slice(0, 6000)}` })),
      ] }),
      db.scoutContact.createMany({ data: [...found].map((value) => ({ leadId: shop.id, kind: "EMAIL" as const, value, source: site!.domain })), skipDuplicates: true }),
      db.scoutLead.update({ where: { id: shop.id }, data: { stage: "CHECKED", checkedAt: new Date(), website: site?.pages[0].url ?? shop.website, domain: site?.domain ?? listed } }),
    ])
    add(job, "checked", "shops checked")
    say(job, `${shop.name}: ${site ? `has a website, ${site.domain}` : listed ? `lists ${listed}, which we couldn't open` : "no website found"}`)
  }
}

const judge = (onlyArea: boolean): Step => async (job) => {
  job.doing = "Judging leads and writing drafts"
  add(job, "judged", "leads judged", 0)
  add(job, "good", "worth contacting", 0)
  for (const { id, name } of await waitingLeads(BATCH, onlyArea ? job.area : undefined)) {
    job.abort.signal.throwIfAborted()
    const result = await judgeLead(id, job.abort.signal)
    if (!result.saved) { say(job, `${name}: left waiting. ${result.why}`); continue }
    add(job, "judged", "leads judged")
    if (result.verdict === "contact" && result.score >= GOOD_SCORE) add(job, "good", "worth contacting")
    say(job, `${name}: ${result.verdict}, ${result.score} out of 100`)
  }
}

const MAX_POST_AGE = 60 // days. The free search runs weeks behind, so a shorter limit finds nothing.
/** Obvious adverts from other developers. The AI sorts out the rest. */
const ADVERT = /\[?for hire\]?|\bI('| a)?m a (web|full|shopify|wordpress|freelance)|\bI('|wi)?ll build|\boffering\b|\$\d+\/hr/i
const REDDIT_SEARCHES = [
  "[Hiring] web developer for my business website", "looking for a web designer for my small business", "need Shopify or WooCommerce developer for my store",
  "need custom software or app developer for my business", "looking for someone to rebuild our company website", "Pakistan business looking for website developer",
  "need JazzCash or Easypaisa payment integration for my website", "UK small business looking for website developer",
]

const searchReddit: Step = async (job) => {
  job.doing = "Searching public Reddit posts"
  add(job, "posts", "new posts", 0)
  const month = new Date().toLocaleDateString("en-GB", { month: "long", year: "numeric" })
  let failed = 0, seen = 0, old = 0, adverts = 0
  for (const query of REDDIT_SEARCHES) {
    job.abort.signal.throwIfAborted()
    try {
      for (const i of await webSearch(`(${query} ${month}) (site:reddit.com/r/)`, 25, job.abort.signal)) {
        const age = ageDays(i.publishedAt)
        if (!i.url || !i.title || !/^https:\/\/(\w+\.)?reddit\.com\/r\//.test(i.url)) continue
        seen++
        if (age === null || age > MAX_POST_AGE) { old++; continue }
        if (ADVERT.test(i.title) && !/\bhiring\b/i.test(i.title)) { adverts++; continue }
        if (await addPost({ network: "reddit", url: i.url, author: i.author, title: i.title, text: i.text, postedAt: i.publishedAt, source: "Public web search" })) add(job, "posts", "new posts")
      }
    } catch (error) {
      job.abort.signal.throwIfAborted()
      failed++
      say(job, `"${query}" failed: ${messageOf(error)}`)
    }
    await pause(2000)
  }
  if (job.counts.posts.n) await logEvent({ actor: systemActor, action: "lead_finder.found", metadata: { network: "reddit", posts: job.counts.posts.n, startedBy: job.startedBy } })
  say(job, `${seen} results: ${old} older than ${MAX_POST_AGE} days or undated, ${adverts} adverts from other developers. Posts you already have aren't added again.`)
  if (failed === REDDIT_SEARCHES.length) throw new Error("None of the searches worked.")
}

/** The only things the app can start. */
const JOBS = {
  more: async (area: AreaKey): Promise<Step[]> => {
    const [waiting, found] = await Promise.all([db.scoutLead.count({ where: { AND: [waitingWhere, { area }] } }), db.scoutLead.count({ where: { stage: "FOUND", area } })])
    return waiting >= BATCH ? [judge(true)] : [...(found ? [] : [findShops]), checkShops, judge(true)]
  },
  judge: async () => [judge(false)],
  reddit: async () => [searchReddit],
  shops: async () => [findShops],
}
export type JobName = keyof typeof JOBS
export const isJob = (s: unknown): s is JobName => typeof s === "string" && Object.hasOwn(JOBS, s)

// The CRM runs as one process (see deploy/ecosystem.config.cjs), so one job slot in memory is enough.
// Every finished lead is already saved; a restart loses only the one in progress.
const memory = globalThis as unknown as { leadFinderJob?: Job }
export const currentJob = () => memory.leadFinderJob

/** One job at a time for the whole team. Returns false when one is already running. */
export function startJob(name: JobName, startedBy: string, area: AreaKey): boolean {
  if (memory.leadFinderJob?.state === "running") return false
  const job: Job = { name, doing: "Starting", startedBy, area, state: "running", log: [], counts: {}, abort: new AbortController() }
  memory.leadFinderJob = job
  void (async () => {
    try {
      for (const step of await JOBS[name](area)) await step(job)
      job.state = "done"
    } catch (error) {
      if (job.abort.signal.aborted) return
      job.state = "failed"
      const why = messageOf(error)
      say(job, /tokens per day|requests per day/i.test(why) ? "Today's free AI allowance is used up. The rest stay under Waiting. Try again in a few hours." : why)
      console.error(`[lead finder] ${name} failed:`, error)
    }
  })()
  return true
}

export function stopJob() {
  const job = memory.leadFinderJob
  if (job?.state !== "running") return
  job.state = "stopped"
  job.abort.abort()
}
