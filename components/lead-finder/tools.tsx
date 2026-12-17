import Link from "next/link"

import { AutoRefresh, GetMoreForm, JobButton, SenderForm } from "@/components/lead-finder/forms"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { can, type CurrentUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { areaItems } from "@/lib/lead-finder/areas"
import { BATCH, currentJob } from "@/lib/lead-finder/jobs"
import { getSender, waitingWhere } from "@/lib/lead-finder/leads"
import { isLeadAiConfigured } from "@/lib/leads/ai"
import { isMailConfigured, mailFromAddress } from "@/lib/mail"

const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

/** What goes inside the Find leads dialog. */
export async function FindLeadsTools() {
  const job = currentJob()
  const running = job?.state === "running"
  const ai = isLeadAiConfigured()
  const [waiting, byArea] = await Promise.all([
    db.scoutLead.count({ where: waitingWhere }),
    db.scoutLead.groupBy({ by: ["area"], where: { kind: "SHOP", stage: "FOUND" }, _count: true }),
  ])
  const unchecked = new Map(byArea.map((a) => [a.area, a._count]))
  const places = areaItems.map(({ value, label }) => ({ value, label: unchecked.has(value) ? `${label} (${unchecked.get(value)} to check)` : label }))
  const steps = [
    { name: "judge", title: "Judge all new leads with AI", about: `Judges up to ${BATCH} new leads the AI hasn't seen and writes messages for the good ones. ${many(waiting, "lead")} waiting. A few minutes.`, label: "Judge them", on: ai && waiting > 0 },
    { name: "reddit", title: "Search Reddit for people hiring", about: "Looks for public posts from people who want a website or app built. About two minutes. No login needed.", label: "Search Reddit", on: true },
  ]
  return (
    <div className="flex flex-col gap-5">
      {running && <p className="rounded-lg bg-primary-tint px-4 py-3">Something is already running. It shows at the top of the page, with a Stop button.</p>}
      <div className="flex flex-col gap-3">
        <div>
          <h3 className="font-medium">Find shops in a city</h3>
          <p className="mt-0.5 text-muted-foreground">Gets the city&apos;s independent shops from open map data, checks {BATCH} of them for a website, then the AI judges them. Five to fifteen minutes the first time for a city.</p>
        </div>
        <GetMoreForm places={places} place={job?.area ?? "karachi"} disabled={running || !ai} />
        <p className="text-xs text-muted-foreground">In the UK, only active limited companies are added, because emailing sole traders needs their consent first.</p>
      </div>
      {steps.map((step) => (
        <div key={step.name} className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <div className="max-w-md"><h3 className="font-medium">{step.title}</h3><p className="mt-0.5 text-muted-foreground">{step.about}</p></div>
          <JobButton name={step.name} disabled={running || !step.on}>{step.label}</JobButton>
        </div>
      ))}
      {!ai && <p className="text-muted-foreground">Finding shops and judging need the AI (GROQ_API_KEY on the server). You can still add and judge leads yourself.</p>}
    </div>
  )
}

/** A slim bar at the top of the page while a search or batch runs, and once after it ends. */
export function JobBar() {
  const job = currentJob()
  if (!job) return null
  const running = job.state === "running"
  const title = { running: `${job.doing}…`, done: "Finished", failed: "Stopped because of a problem", stopped: "Stopped" }[job.state]
  const counts = Object.values(job.counts).map((c) => `${c.n} ${c.label}`).join(", ")
  return (
    <div aria-live="polite" className="rounded-xl bg-card px-4 py-3 text-sm shadow-xs ring-1 ring-border">
      {running && <AutoRefresh />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">{title}</p>
          <p className="text-muted-foreground tabular-nums">{counts && `${counts}. `}Started by {job.startedBy}.{running && " You can keep working."}</p>
        </div>
        {running && <JobButton name="stop">Stop</JobButton>}
      </div>
      {running && <div aria-hidden className="mt-3 h-1 overflow-hidden rounded-full bg-muted"><div className="h-full w-1/3 animate-pulse rounded-full bg-primary" /></div>}
      {job.log.length > 0 && (
        <details open={job.state === "failed"} className="mt-2">
          <summary className="cursor-pointer text-muted-foreground">Details</summary>
          <pre className="mt-2 max-h-56 overflow-auto rounded-md bg-surface p-3 text-xs leading-relaxed whitespace-pre-wrap">{job.log.slice(-60).join("\n")}</pre>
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
