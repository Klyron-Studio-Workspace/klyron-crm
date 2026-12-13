import Link from "next/link"

import { AutoRefresh, GetMoreForm, JobButton, PastePostForm, SenderForm } from "@/components/lead-finder/forms"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { can, type CurrentUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { areaItems } from "@/lib/lead-finder/areas"
import { BATCH, currentJob } from "@/lib/lead-finder/jobs"
import { getSender } from "@/lib/lead-finder/leads"
import { isLeadAiConfigured } from "@/lib/leads/ai"
import { isMailConfigured, mailFromAddress } from "@/lib/mail"

const PAGE = "/productivity/lead-finder"
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`

export async function GetLeads({ review }: { review: number }) {
  const job = currentJob()
  const running = job?.state === "running"
  const ai = isLeadAiConfigured()
  const [waiting, byArea] = await Promise.all([
    db.scoutLead.count({ where: { stage: "CHECKED" } }),
    db.scoutLead.groupBy({ by: ["area"], where: { kind: "SHOP", stage: "FOUND" }, _count: true }),
  ])
  const unchecked = new Map(byArea.map((a) => [a.area, a._count]))
  const places = areaItems.map(({ value, label }) => ({ value, label: unchecked.has(value) ? `${label} (${unchecked.get(value)} to check)` : label }))
  const steps = [
    { name: "judge", title: "Judge what's waiting", about: `Judges up to ${BATCH} waiting leads and writes the drafts. ${many(waiting, "lead")} waiting.`, label: "Start judging", on: ai && waiting > 0 },
    { name: "reddit", title: "Search Reddit", about: "Looks for public posts from people who want to hire someone. No login needed.", label: "Search", on: true },
  ]
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      {job && <JobStatus />}
      <Card>
        <CardContent className="flex-row flex-wrap items-center justify-between gap-4">
          <div className="max-w-lg">
            <CardTitle>Get more leads</CardTitle>
            <CardDescription className="mt-1">
              Pick a city. This finds its shops, checks {BATCH} of them for a website, then judges them and writes the drafts. It can take several minutes. You can leave this page.
            </CardDescription>
          </div>
          <GetMoreForm places={places} place={job?.area ?? "karachi"} disabled={running || !ai} />
          <p className="w-full text-xs text-muted-foreground">In the UK, only active limited companies are added, because emailing sole traders needs their consent first. Few of them lack a website, so there it also looks for sites with problems.</p>
          {!ai && <p className="w-full text-sm text-muted-foreground">Judging needs GROQ_API_KEY on the server. Claude can also judge leads through the MCP connection.</p>}
        </CardContent>
      </Card>
      <Card>
        <CardContent className="gap-0 divide-y divide-border">
          {steps.map((step) => (
            <div key={step.name} className="flex flex-wrap items-center justify-between gap-4 py-4 first:pt-0">
              <div className="max-w-lg"><h3 className="font-medium">{step.title}</h3><p className="mt-0.5 text-muted-foreground">{step.about}</p></div>
              <JobButton name={step.name} disabled={running || !step.on}>{step.label}</JobButton>
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-4 pt-4">
            <div className="max-w-lg"><h3 className="font-medium">Add a post yourself</h3><p className="mt-0.5 text-muted-foreground">For posts you spot on Facebook, Instagram, LinkedIn or X.</p></div>
            <Button variant="secondary" nativeButton={false} render={<Link href={`${PAGE}?view=paste`} />}>Paste a post</Button>
          </div>
        </CardContent>
      </Card>
      {review > 0 && !running && <p className="text-sm"><Link href={PAGE} className="text-primary-strong underline-offset-4 hover:underline">{many(review, "lead")} ready to review</Link></p>}
    </div>
  )
}

function JobStatus() {
  const job = currentJob()!
  const running = job.state === "running"
  const title = { running: `${job.doing}…`, done: "Finished", failed: "Stopped because of a problem", stopped: "Stopped" }[job.state]
  const counts = Object.values(job.counts).map((c) => `${c.n} ${c.label}`).join(", ")
  return (
    <Card aria-live="polite">
      {running && <AutoRefresh />}
      <CardContent>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <CardTitle>{title}</CardTitle>
            <CardDescription className="mt-1 tabular-nums">{counts && `${counts}. `}Started by {job.startedBy}.{running && " You can keep reviewing while this runs."}</CardDescription>
          </div>
          {running && <JobButton name="stop">Stop</JobButton>}
        </div>
        {job.log.length > 0 && (
          <details open={job.state === "failed"}>
            <summary className="cursor-pointer text-muted-foreground">Details</summary>
            <pre className="mt-2 max-h-56 overflow-auto rounded-md bg-surface p-3 text-xs leading-relaxed whitespace-pre-wrap">{job.log.slice(-60).join("\n")}</pre>
          </details>
        )}
      </CardContent>
    </Card>
  )
}

export function PastePost() {
  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <CardTitle>Paste a post</CardTitle>
        <CardDescription>Found someone on social media asking for a website or app? Add their post here to have it judged and a reply drafted.</CardDescription>
      </CardHeader>
      <CardContent><PastePostForm /></CardContent>
    </Card>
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
