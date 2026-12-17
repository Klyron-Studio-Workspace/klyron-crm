import Link from "next/link"

import { AutoRefresh, FindShopsForm, SearchButton, SenderForm, StopSearch } from "@/components/lead-finder/forms"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { can, type CurrentUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { formatDateTime } from "@/lib/format"
import { areaItems } from "@/lib/lead-finder/areas"
import { BATCH } from "@/lib/lead-finder/jobs"
import { getSender, waitingWhere } from "@/lib/lead-finder/leads"
import { activeSearches, endedLately, latestSearchOf, type SearchView } from "@/lib/lead-finder/searches"
import { isLeadAiConfigured } from "@/lib/leads/ai"
import { isMailConfigured, mailFromAddress } from "@/lib/mail"

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`
const NO_AI = "Needs the AI key (GROQ_API_KEY), which isn't set on this server."

/** What goes inside the Find leads dialog: the person's own search. */
export async function FindLeadsTools({ user }: { user: CurrentUser }) {
  const ai = isLeadAiConfigured()
  const [mine, waiting, byArea] = await Promise.all([
    activeSearches().then((all) => all.find((s) => s.ownerId === user.id) ?? null),
    db.scoutLead.count({ where: { AND: [waitingWhere, { ownerId: user.id }] } }),
    db.scoutLead.groupBy({ by: ["area"], where: { kind: "SHOP", stage: "FOUND", ownerId: null }, _count: true }),
  ])
  const unchecked = new Map(byArea.map((a) => [a.area, a._count]))
  const places = areaItems.map(({ value, label }) => ({ value, label: unchecked.has(value) ? `${label} (${unchecked.get(value)} to check)` : label }))
  const busy = mine ? `You have a search running: ${mine.label}. Stop it first.` : null
  return (
    <div className="flex flex-col gap-5">
      {mine && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-primary-tint px-4 py-3">
          <p>Your search is {mine.state === "PAUSED" ? "paused" : "running"}: {mine.label}. It shows at the top of the page.</p>
          <StopSearch id={mine.id} label="Stop my search" />
        </div>
      )}
      <div className="flex flex-col gap-3">
        <div>
          <h3 className="font-medium">Find shops in a city</h3>
          <p className="mt-0.5 text-muted-foreground">Gets the city&apos;s independent shops from open map data, then keeps checking them for a website, {BATCH} at a time, and has the AI judge them, until the city is used up. The shops it checks become your leads. A colleague searching the same city at the same time gets different shops.</p>
        </div>
        <FindShopsForm places={places} place="karachi" disabled={Boolean(busy) || !ai} why={busy ?? (ai ? null : NO_AI)} />
        <p className="text-xs text-muted-foreground">In the UK, only active limited companies are added, because emailing sole traders needs their consent first.</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div className="max-w-md"><h3 className="font-medium">Judge my new leads with AI</h3><p className="mt-0.5 text-muted-foreground">Judges your leads the AI hasn&apos;t seen and writes messages for the good ones. {many(waiting, "lead")} waiting.</p></div>
        <SearchButton kind="judge" disabled={Boolean(busy) || !ai || waiting === 0} why={busy ?? (!ai ? NO_AI : waiting === 0 ? "You have no new leads waiting." : null)}>Judge them</SearchButton>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div className="max-w-md"><h3 className="font-medium">Search Reddit for people hiring</h3><p className="mt-0.5 text-muted-foreground">Looks for public posts from people who want a website or app built. About two minutes. New posts become your leads.</p></div>
        <SearchButton kind="reddit" disabled={Boolean(busy)} why={busy}>Search Reddit</SearchButton>
      </div>
    </div>
  )
}

const countsLine = (s: SearchView) => Object.values(s.counts).filter((c) => c.n > 0).map((c) => `${c.n} ${c.label}`).join(", ")

/** Every running or paused search, the team's included, plus the person's own last one once it ends. */
export async function SearchesBar({ user }: { user: CurrentUser }) {
  const boss = user.role === "OWNER" || user.role === "ADMIN"
  const [active, latest] = await Promise.all([activeSearches(), latestSearchOf(user.id)])
  // Your own finished search shows for half a day, so you see how it ended.
  const ended = latest && !active.some((s) => s.id === latest.id) && endedLately(latest) ? latest : null
  if (!active.length && !ended) return null
  const mine = active.find((s) => s.ownerId === user.id) ?? ended
  return (
    <div aria-live="polite" className="flex flex-col gap-2 rounded-xl bg-card px-4 py-3 text-sm shadow-xs ring-1 ring-border">
      {active.some((s) => s.state === "RUNNING") && <AutoRefresh />}
      {[...active, ...(ended ? [ended] : [])].map((s) => {
        const own = s.ownerId === user.id
        const counts = countsLine(s)
        return (
          <div key={s.id} className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p><span className="font-medium">{own ? "You" : s.ownerName}: {s.label}</span>{s.state === "PAUSED" ? " (paused)" : ""}{counts && <span className="text-muted-foreground tabular-nums">, {counts}</span>}</p>
              <p className="text-muted-foreground">{s.doing}{s.state === "RUNNING" && "…"}{s.state === "PAUSED" && s.retryAt ? ` Next try ${formatDateTime(s.retryAt)}.` : ""}</p>
            </div>
            {(s.state === "RUNNING" || s.state === "PAUSED") && (own || boss) && <StopSearch id={s.id} />}
          </div>
        )
      })}
      {mine && mine.log.length > 0 && (
        <details open={mine.state === "FAILED"}>
          <summary className="cursor-pointer text-muted-foreground">Details of your search</summary>
          <pre className="mt-2 max-h-56 overflow-auto rounded-md bg-surface p-3 text-xs leading-relaxed whitespace-pre-wrap">{mine.log.slice(-60).join("\n")}</pre>
        </details>
      )}
    </div>
  )
}

export async function SenderDetails({ user }: { user: CurrentUser }) {
  const [sender, canEdit] = await Promise.all([getSender(user.name), can(user, "settings", "WRITE")])
  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>Sender details</CardTitle>
        <CardDescription>What goes on outreach emails. Nothing can be sent until the address is filled in.</CardDescription>
      </CardHeader>
      <CardContent className="gap-5">
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[8rem_1fr]">
          <dt className="text-muted-foreground">Your name</dt>
          <dd>{user.name}</dd>
          <dt className="text-muted-foreground">Postal address</dt>
          <dd className="whitespace-pre-line">{sender.address || "Missing."} {canEdit && <Link href="/settings/billing" className="text-primary-strong underline-offset-4 hover:underline">{sender.address ? "Change" : "Add it in Settings, Billing"}</Link>}</dd>
          <dt className="text-muted-foreground">Mail server</dt>
          <dd>{isMailConfigured() ? "Connected through the CRM's own email settings" : "Not set up on this server"}</dd>
        </dl>
        <SenderForm outreachFrom={sender.outreachFrom ?? ""} fallback={mailFromAddress()} canEdit={canEdit} />
        {sender.footer && <div className="border-t border-border pt-4"><h3 className="font-medium">Added under every email</h3><p className="mt-2 leading-relaxed whitespace-pre-line text-muted-foreground">{sender.footer}</p></div>}
      </CardContent>
    </Card>
  )
}
