import type { Metadata } from "next"

import { PageHeader } from "@/components/layout/page-header"
import { ApprovalButtons, ApprovalsLive } from "@/components/mcp/approval-buttons"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent } from "@/components/ui/card"
import { requireTeamUser } from "@/lib/auth/dal"
import { formatDateTime } from "@/lib/format"
import { listRequests } from "@/lib/mcp/approvals"

export const metadata: Metadata = { title: "Approvals" }

type Request = Awaited<ReturnType<typeof listRequests>>[number]

const badges = { APPROVED: ["success", "Approved"], DECLINED: ["neutral", "Declined"], EXPIRED: ["neutral", "Expired"] } as const

/** Record IDs mean nothing to a person; the title already says which record it is. */
const details = (input: Request["input"]) =>
  Object.entries(input).filter(([key, value]) => !/Id$|^jid$/.test(key) && value !== "" && value !== null && !(Array.isArray(value) && !value.length))

const label = (key: string) => key.charAt(0).toUpperCase() + key.slice(1).replace(/([A-Z])/g, " $1").toLowerCase()
const show = (value: unknown) => (typeof value === "string" ? value : Array.isArray(value) ? value.map(String).join(", ") : value === true ? "Yes" : value === false ? "No" : String(value))

function Waiting({ request }: { request: Request }) {
  const rows = details(request.input)
  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        <div>
          <h3 className="font-medium break-words">{request.title}</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">Requested {formatDateTime(request.createdAt)}</p>
        </div>
        {rows.length > 0 && (
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
            {rows.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="text-muted-foreground">{label(key)}</dt>
                <dd className="max-h-80 overflow-y-auto break-words whitespace-pre-wrap">{show(value)}</dd>
              </div>
            ))}
          </dl>
        )}
        <ApprovalButtons requestId={request.id} />
      </CardContent>
    </Card>
  )
}

export default async function ApprovalsPage() {
  const user = await requireTeamUser()
  const requests = await listRequests(user.id, 100)
  const waiting = requests.filter((r) => r.status === "PENDING")
  const answered = requests.filter((r) => r.status !== "PENDING").slice(0, 30)
  return (
    <>
      <ApprovalsLive />
      <PageHeader title="Approvals" description="What your connected AI assistant wants to do. Nothing here happens until you approve it." />
      <section aria-label="Waiting for you" className="flex max-w-3xl flex-col gap-3">
        {waiting.length ? waiting.map((r) => <Waiting key={r.id} request={r} />) : <p className="text-sm text-muted-foreground">Nothing is waiting for you.</p>}
      </section>
      {answered.length > 0 && (
        <section className="max-w-3xl">
          <h2 className="mb-2 text-sm font-medium">Answered</h2>
          <ul className="divide-y divide-border border-y border-border">
            {answered.map((r) => {
              const failed = r.status === "APPROVED" && (r.isError || r.result === null)
              const [variant, text] = failed ? (["warning", r.isError ? "Didn't work" : "Not finished"] as const) : badges[r.status as keyof typeof badges]
              return (
                <li key={r.id} className="flex items-start justify-between gap-4 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="break-words">{r.title}</p>
                    {r.isError && <p className="mt-0.5 text-xs break-words text-primary-strong">{r.result}</p>}
                    <p className="mt-0.5 text-xs text-muted-foreground">{formatDateTime(r.decidedAt ?? r.createdAt)}</p>
                  </div>
                  <Badge variant={variant}>{text}</Badge>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </>
  )
}
