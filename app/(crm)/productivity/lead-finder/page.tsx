import type { Metadata } from "next"
import Link from "next/link"
import { InboxIcon } from "lucide-react"

import { EmptyState } from "@/components/crm/empty-state"
import { PageHeader } from "@/components/layout/page-header"
import { FoundLeadDetail } from "@/components/lead-finder/detail"
import { UndoForm } from "@/components/lead-finder/forms"
import { GetLeads, PastePost, SenderDetails } from "@/components/lead-finder/tools"
import { Button } from "@/components/ui/button"
import { can, requirePermission } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { FinderFilters } from "@/components/lead-finder/filters"
import { filterWhere, listOf, listOrder, listWhere, readFilters, statusOf, views } from "@/lib/lead-finder/filters"
import { currentJob } from "@/lib/lead-finder/jobs"
import { getFoundLead } from "@/lib/lead-finder/leads"
import { cn } from "@/lib/utils"

export const metadata: Metadata = { title: "Lead finder" }

const PAGE = "/productivity/lead-finder"

const tools = { get: "Get leads", paste: "Paste a post", sender: "Sender details" } as const
const did: Record<string, string> = { approve: "approved", reject: "rejected", sent: "marked as sent", emailed: "emailed", never: "won't be contacted again" }

export default async function LeadFinderPage({ searchParams }: PageProps<"/productivity/lead-finder">) {
  const user = await requirePermission("leads", "READ")
  const canWrite = await can(user, "leads", "WRITE")
  const sp = await searchParams
  const one = (key: string) => (Array.isArray(sp[key]) ? sp[key][0] : sp[key])
  const asked = one("view") ?? ""
  const leadId = one("lead")
  const filters = readFilters(one)
  const href = (query: Record<string, string>) => `${PAGE}?${new URLSearchParams({ ...query, ...filters })}`
  const tool = canWrite && Object.hasOwn(tools, asked) ? (asked as keyof typeof tools) : null

  const names = Object.keys(views)
  const counts = Object.fromEntries(await Promise.all(names.map(async (name) => [name, await db.scoutLead.count({ where: listWhere(name, filters) })] as const)))

  // A link with only a lead opens whichever list that lead is in now.
  let view = names.includes(asked) ? asked : "review"
  if (!asked && leadId) {
    for (const name of names) if (name !== "all" && await db.scoutLead.count({ where: { AND: [{ id: leadId }, views[name].where] } })) view = name
  }
  const rows = tool
    ? []
    : await db.scoutLead.findMany({ where: listWhere(view, filters), orderBy: listOrder, take: 200, select: { id: true, kind: true, name: true, category: true, score: true, stage: true, verdict: true } })
  const index = Math.max(rows.findIndex((r) => r.id === leadId), 0)
  const chosen = rows[index] ? await getFoundLead(rows[index].id) : null

  const was = one("was")
  const done = did[one("did") ?? ""]
  const changed = !tool && done && was ? await db.scoutLead.findUnique({ where: { id: was }, select: { id: true, name: true } }) : null
  const types = tool ? [] : (await db.scoutLead.groupBy({ by: ["category"], where: { stage: { not: "EXPIRED" } }, orderBy: { category: "asc" } })).map((t) => t.category)
  const filtered = Object.keys(filterWhere(filters)).length > 0
  const running = currentJob()?.state === "running"

  return (
    <>
      <PageHeader
        title="Lead finder"
        description="Find possible customers, check the drafts, and send the good ones."
        actions={canWrite && Object.entries(tools).map(([key, label]) => (
          <Button key={key} variant={key === "get" ? "default" : "secondary"} nativeButton={false} aria-current={tool === key ? "page" : undefined} render={<Link href={`${PAGE}?view=${key}`} />}>
            {key === "get" && running ? "Getting leads…" : label}
          </Button>
        ))}
      />
      <nav aria-label="Lead lists" className="-mb-px flex gap-6 overflow-x-auto overflow-y-hidden border-b border-border [scrollbar-width:none]">
        {names.map((name) => {
          const active = !tool && view === name
          return (
            <Link
              key={name} href={href({ view: name })} aria-current={active ? "page" : undefined}
              className={cn("-mb-px border-b-2 py-2.5 text-sm font-medium whitespace-nowrap transition-colors", active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
            >
              {views[name].label} <span className="ml-0.5 tabular-nums">{counts[name]}</span>
            </Link>
          )
        })}
      </nav>

      {!tool && <FinderFilters types={types} exportHref={`${PAGE}/export?${new URLSearchParams({ view, ...filters })}`} found={counts[view]} />}

      {changed && (
        <div role="status" className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-lg border border-border bg-card px-4 py-2.5 text-sm">
          <p className="min-w-0"><span className="font-medium">{changed.name}</span> {done}.</p>
          {one("did") === "approve" && <Link href={href({ view: "approved", lead: changed.id })} className="font-medium text-primary-strong underline-offset-4 hover:underline">Send it now</Link>}
          {canWrite && !["never", "emailed"].includes(one("did")!) && <UndoForm id={changed.id} label="Undo" />}
        </div>
      )}

      {tool === "get" ? <GetLeads review={counts.review} />
        : tool === "paste" ? <PastePost />
        : tool === "sender" ? <SenderDetails user={user} />
        : !chosen && filtered ? (
          <EmptyState icon={InboxIcon} title="No leads match these filters" description={`Nothing under ${views[view].label} fits. Try another list, or clear the filters.`} />
        ) : !chosen ? (
          <EmptyState icon={InboxIcon} title={views[view].empty[0]} description={views[view].empty[1]} action={canWrite && <Button nativeButton={false} render={<Link href={`${PAGE}?view=get`} />}>Get leads</Button>} />
        ) : (
          <div className="grid items-start gap-5 lg:grid-cols-[17rem_minmax(0,1fr)]">
            <ul className="max-h-60 divide-y divide-border overflow-y-auto rounded-xl bg-card shadow-xs ring-1 ring-border lg:sticky lg:top-20 lg:max-h-[calc(100dvh-6rem)]">
              {rows.map((r) => (
                <li key={r.id}>
                  <Link
                    href={href({ view, lead: r.id })} scroll={false} aria-current={r.id === chosen.id ? "true" : undefined}
                    className={cn("flex items-center gap-3 px-3 py-2.5 transition-colors hover:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset", r.id === chosen.id && "bg-primary-tint hover:bg-primary-tint")}
                  >
                    {r.score !== null && <span className="w-7 shrink-0 text-right font-semibold tabular-nums">{r.score}</span>}
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{r.name}</span>
                      <span className="block truncate text-xs text-muted-foreground first-letter:uppercase">{r.category.replaceAll("_", " ")}{r.kind === "POST" && " post"}{view === "all" && `, ${statusOf(r).toLowerCase()}`}</span>
                    </span>
                  </Link>
                </li>
              ))}
              {counts[view] > rows.length && <li className="px-3 py-2.5 text-xs text-muted-foreground">Showing the first {rows.length} of {counts[view]}. The export has them all.</li>}
            </ul>
            <FoundLeadDetail key={chosen.id} lead={chosen} view={view === "all" ? listOf(chosen) : view} next={(rows[index + 1] ?? rows[index - 1])?.id ?? ""} user={user} canWrite={canWrite} />
          </div>
        )}
    </>
  )
}
