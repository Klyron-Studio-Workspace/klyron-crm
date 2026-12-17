import type { Metadata } from "next"
import Link from "next/link"
import { InboxIcon } from "lucide-react"

import { EmptyState } from "@/components/crm/empty-state"
import { PageHeader } from "@/components/layout/page-header"
import { AddLeadDialog, FindLeadsDialog } from "@/components/lead-finder/dialogs"
import { FinderFilters } from "@/components/lead-finder/filters"
import { LeadPanel } from "@/components/lead-finder/lead-panel"
import { LeadTable, type TableRowData } from "@/components/lead-finder/lead-table"
import { FindLeadsTools, JobBar, SenderDetails } from "@/components/lead-finder/tools"
import { Button } from "@/components/ui/button"
import { can, requirePermission } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { formatShortDate } from "@/lib/format"
import { AREAS, areaItems, COUNTRIES, type AreaKey } from "@/lib/lead-finder/areas"
import { FREEMAIL } from "@/lib/lead-finder/contact"
import { filterWhere, isTab, listWhere, orderOf, PAGE_SIZE, readFilters, readSort, type Tab } from "@/lib/lead-finder/filters"
import { currentJob } from "@/lib/lead-finder/jobs"
import { DAILY_LIMIT, getFoundLead, sentInLastDay } from "@/lib/lead-finder/leads"
import { STATUS_KEYS, STATUSES, statusOf } from "@/lib/lead-finder/status"
import { isLeadAiConfigured } from "@/lib/leads/ai"
import { cn } from "@/lib/utils"

export const metadata: Metadata = { title: "Lead finder" }

const PAGE = "/productivity/lead-finder"
const TABS: Tab[] = ["all", ...STATUS_KEYS]
const tabLabel = (tab: Tab) => (tab === "all" ? "All" : STATUSES[tab].label)

export default async function LeadFinderPage({ searchParams }: PageProps<"/productivity/lead-finder">) {
  const user = await requirePermission("leads", "READ")
  const canWrite = await can(user, "leads", "WRITE")
  const aiOn = isLeadAiConfigured()
  const sp = await searchParams
  const one = (key: string) => (Array.isArray(sp[key]) ? sp[key][0] : sp[key])
  const filters = readFilters(one)
  const sort = readSort(one("sort"), one("dir"))
  const leadId = one("lead")
  const lead = leadId ? await getFoundLead(leadId) : null

  // A link with only a lead opens the tab that lead is in now.
  const asked = one("tab")
  const leadStatus = lead ? statusOf(lead) : null
  const tab: Tab = isTab(asked) ? asked : leadStatus && leadStatus !== "expired" ? leadStatus : "review"
  const keep = { tab, ...filters, ...(one("sort") ? { sort: sort.key, dir: sort.dir } : {}) }
  const href = (extra: Record<string, string>) => `${PAGE}?${new URLSearchParams({ ...keep, ...extra })}`

  const [counts, sentToday] = await Promise.all([
    Promise.all(TABS.map((t) => db.scoutLead.count({ where: listWhere(t, filters) }))).then((n) => Object.fromEntries(TABS.map((t, i) => [t, n[i]])) as Record<Tab, number>),
    sentInLastDay(),
  ])
  const pages = Math.max(1, Math.ceil(counts[tab] / PAGE_SIZE))
  const page = Math.min(Math.max(1, Number.parseInt(one("page") ?? "1", 10) || 1), pages)
  const found = await db.scoutLead.findMany({
    where: listWhere(tab, filters), orderBy: orderOf(sort), skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE,
    select: { id: true, kind: true, name: true, category: true, area: true, country: true, stage: true, shownScore: true, myScore: true, verdict: true, foundAt: true, author: true, sendToId: true, contacts: { where: { kind: "EMAIL" }, select: { id: true, value: true } } },
  })
  const rows: TableRowData[] = found.map((r) => {
    const status = statusOf(r)
    const email = r.contacts.find((c) => c.id === r.sendToId) ?? r.contacts.find((c) => !FREEMAIL.has(c.value.split("@")[1])) ?? r.contacts[0]
    return {
      id: r.id, name: r.name, mine: r.myScore !== null, score: r.shownScore,
      type: r.kind === "POST" ? `${r.category} post${r.author ? ` by ${r.author}` : ""}` : r.category.replaceAll("_", " "),
      place: r.area ? AREAS[r.area as AreaKey]?.label ?? r.area : COUNTRIES[r.country ?? ""] ?? r.country ?? "",
      email: email?.value ?? null, ai: r.verdict ? (r.verdict.toLowerCase() as TableRowData["ai"]) : null,
      status: status === "expired" ? "Expired" : STATUSES[status].label, found: formatShortDate(r.foundAt),
    }
  })

  const types = (await db.scoutLead.groupBy({ by: ["category"], where: { stage: { not: "EXPIRED" } }, orderBy: { category: "asc" } })).map((t) => t.category)
  const filtered = Object.keys(filterWhere(filters)).length > 0
  const running = currentJob()?.state === "running"
  const places = [...areaItems, ...Object.entries(COUNTRIES).map(([value, label]) => ({ value, label: `${label} (another city)` }))]

  // ‹ › in the panel walk through this page of the table.
  const at = lead ? rows.findIndex((r) => r.id === lead.id) : -1
  const stepTo = (i: number) => (at >= 0 && rows[i] ? href({ ...(page > 1 ? { page: String(page) } : {}), lead: rows[i].id }) : null)
  const back = href(page > 1 ? { page: String(page) } : {})

  // The whole team's to-do list, in one line.
  const left = Math.max(0, DAILY_LIMIT - sentToday)
  const allCounts = filtered ? null : counts
  const todo = [
    allCounts && allCounts.review > 0 && { tab: "review", text: `${allCounts.review} to review` },
    allCounts && allCounts.approved > 0 && { tab: "approved", text: `${allCounts.approved} approved, ready to send (${left} of ${DAILY_LIMIT} emails left today)` },
    allCounts && allCounts.new > 0 && { tab: "new", text: `${allCounts.new} new` },
  ].filter((x): x is { tab: string; text: string } => Boolean(x))

  const senderView = one("view") === "sender"

  return (
    <>
      <PageHeader
        title="Lead finder"
        description="Find possible customers, decide who to contact, and send the message."
        actions={canWrite && (
          <>
            <Button variant="ghost" nativeButton={false} render={<Link href={`${PAGE}?view=sender`} />}>Sender details</Button>
            <FindLeadsDialog running={running}><FindLeadsTools /></FindLeadsDialog>
            <AddLeadDialog places={places} aiOn={aiOn} />
          </>
        )}
      />

      <JobBar />

      {senderView ? (
        <div className="flex flex-col gap-4">
          <Link href={PAGE} className="text-sm text-primary-strong underline-offset-4 hover:underline">← Back to leads</Link>
          <SenderDetails user={user} />
        </div>
      ) : (
        <>
          {todo.length > 0 && (
            <p className="text-sm">
              <span className="font-medium">To do: </span>
              {todo.map((t, i) => <span key={t.tab}>{i > 0 && " · "}<Link href={`${PAGE}?tab=${t.tab}`} className="text-primary-strong underline-offset-4 hover:underline">{t.text}</Link></span>)}
            </p>
          )}

          <nav aria-label="Lead statuses" className="-mb-px flex gap-6 overflow-x-auto overflow-y-hidden border-b border-border [scrollbar-width:none]">
            {TABS.map((t) => (
              <Link
                key={t} href={`${PAGE}?${new URLSearchParams({ tab: t, ...filters })}`} aria-current={tab === t ? "page" : undefined}
                className={cn("-mb-px border-b-2 py-2.5 text-sm font-medium whitespace-nowrap transition-colors", tab === t ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
              >
                {tabLabel(t)} <span className="ml-0.5 tabular-nums">{counts[t]}</span>
              </Link>
            ))}
          </nav>

          <FinderFilters types={types} exportHref={`${PAGE}/export?${new URLSearchParams({ ...keep })}`} found={counts[tab]} />

          {rows.length ? (
            <LeadTable
              rows={rows} showStatus={tab === "all"} canWrite={canWrite} aiOn={aiOn}
              moveTo={STATUS_KEYS.filter((s) => s !== "never" && s !== tab).map((s) => ({ value: s, label: STATUSES[s].label }))}
              exportHref={`${PAGE}/export?${new URLSearchParams({ ...keep })}`} page={page} pages={pages} total={counts[tab]}
            />
          ) : filtered ? (
            <EmptyState icon={InboxIcon} title="No leads match these filters" description={`Nothing under ${tabLabel(tab)} fits. Try another tab, or clear the filters.`} />
          ) : (
            <EmptyState icon={InboxIcon} title={tab === "all" ? "No leads yet" : STATUSES[tab].empty[0]} description={tab === "all" ? "Add a lead yourself, or use Find leads." : STATUSES[tab].empty[1]} />
          )}

          {lead && leadStatus !== "expired" && (
            <LeadPanel
              key={lead.id} lead={lead} user={user} canWrite={canWrite} aiOn={aiOn}
              closeHref={back} prevHref={stepTo(at - 1)} nextHref={stepTo(at + 1)} back={back}
            />
          )}
        </>
      )}
    </>
  )
}

