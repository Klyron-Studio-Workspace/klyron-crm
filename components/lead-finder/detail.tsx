import Link from "next/link"

import { CopyReply, MarkSentForm, ReviewForm, SendForm, UndoForm } from "@/components/lead-finder/forms"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import type { CurrentUser } from "@/lib/auth/dal"
import { blockReason, emailsOf, getSender, NEVER, type FullLead } from "@/lib/lead-finder/leads"
import { ageDays, footer, type Evidence } from "@/lib/lead-finder/rules"
import { cn } from "@/lib/utils"

const SENDER_PAGE = "/productivity/lead-finder?view=sender"

type DetailProps = { lead: FullLead; view: string; next: string; user: CurrentUser; canWrite: boolean }

export async function FoundLeadDetail({ lead, view, next, user, canWrite }: DetailProps) {
  const isShop = lead.kind === "SHOP"
  const [blocked, sender] = await Promise.all([blockReason(lead), getSender(user.name, lead.country)])
  const emails = emailsOf(lead)
  const age = isShop ? null : ageDays(lead.postedAt)
  const old = age !== null && age > 14
  const judged = lead.assessedAt !== null
  const reviewing = canWrite && (view === "review" || view === "unsure")
  const showMessage = judged && (view !== "skipped" && view !== "waiting") && (reviewing || Boolean(lead.body))
  const full = isShop && sender.footer ? `${lead.body}\n\n${sender.footer}` : (lead.body ?? "")
  const links: [string, string | null][] = isShop ? [["Social page", lead.url], ["Website", lead.website]] : [["Open the post", lead.url]]

  return (
    <article className="min-w-0 rounded-xl bg-card text-sm shadow-xs ring-1 ring-border">
      <header className="flex flex-col gap-3 border-b border-border p-5 sm:px-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-heading text-xl font-semibold tracking-tight text-balance break-words">{lead.name}</h2>
            <p className="mt-1 text-muted-foreground">
              {isShop ? lead.address : `${lead.author ? `By ${lead.author}, ` : ""}${age === null ? "date unknown" : age === 0 ? "posted today" : `posted ${age} day${age === 1 ? "" : "s"} ago`}`}
            </p>
          </div>
          {lead.score !== null && (
            <p className="shrink-0 text-right text-xs text-muted-foreground"><span className="block font-heading text-3xl leading-none font-semibold text-foreground tabular-nums">{lead.score}</span>out of 100</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <Badge variant={blocked ? "destructive" : old ? "warning" : "success"} className="h-auto whitespace-normal">
            {blocked ?? (isShop ? "Email allowed" : old ? "Old post. Check it's still open before replying" : "Reply by hand, from your own account")}
          </Badge>
          {links.map(([label, url]) => url && /^https?:\/\//.test(url) && (
            <a key={label} href={url} target="_blank" rel="noopener noreferrer" className="text-primary-strong underline-offset-4 hover:underline">{label}</a>
          ))}
          {lead.company && <a href={`https://find-and-update.company-information.service.gov.uk/company/${lead.company}`} target="_blank" rel="noopener noreferrer" className="text-primary-strong underline-offset-4 hover:underline">Company {lead.company}</a>}
          {emails.map((email) => <span key={email} className="break-all text-muted-foreground">{email}</span>)}
        </div>
      </header>

      <div className={cn("grid", showMessage && "xl:grid-cols-[2fr_3fr]")}>
        <div className="flex min-w-0 flex-col gap-5 p-5 sm:p-6">
          {judged ? <Reasons lead={lead} /> : <p className="text-muted-foreground">This hasn&apos;t been judged yet.</p>}
          {!isShop && lead.text && (
            <details open={!judged} className="border-t border-border pt-4">
              <summary className="cursor-pointer font-medium">Full post</summary>
              <p className="mt-3 max-w-prose leading-relaxed break-words whitespace-pre-wrap">{lead.text}</p>
            </details>
          )}
          {view === "skipped" && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 border-t border-border pt-4">
              <p>{!lead.rejectReason ? "The AI skipped this." : lead.rejectReason === NEVER ? "Marked never to be contacted." : `Rejected: ${lead.rejectReason}`}</p>
              {canWrite && lead.rejectReason && lead.rejectReason !== NEVER && <UndoForm id={lead.id} label="Put back" />}
            </div>
          )}
        </div>

        {showMessage && (
          <section className="flex min-w-0 flex-col gap-4 border-t border-border p-5 sm:p-6 xl:border-t-0 xl:border-l">
            {reviewing ? (
              <>
                <h3 className="font-medium">{!lead.body ? "Write your own message" : isShop ? "Draft email" : "Draft reply"}</h3>
                {!lead.body && <p className="text-muted-foreground">There&apos;s no draft for this one. Write it yourself, or reject the lead.</p>}
                <ReviewForm id={lead.id} isShop={isShop} subject={lead.subject ?? ""} body={lead.body ?? ""} canApprove={!blocked} view={view} next={next}>
                  {isShop && !blocked && (
                    <div className="text-xs leading-relaxed text-muted-foreground">
                      <p className="font-medium text-foreground">Added below your message</p>
                      <p className="mt-1 whitespace-pre-line">{sender.footer ?? footer(user.name, "(postal address missing)", lead.country)}</p>
                      {!sender.footer && <Link href={SENDER_PAGE} className="mt-1 inline-block text-primary-strong underline-offset-4 hover:underline">Set up sender details</Link>}
                    </div>
                  )}
                </ReviewForm>
              </>
            ) : (
              <>
                <h3 className="font-medium">{isShop ? lead.subject : "Your reply"}</h3>
                <p className="max-w-prose leading-relaxed break-words whitespace-pre-line">{full}</p>
                {canWrite && view === "approved" && (blocked ? <p className="text-primary-strong">{blocked}. Don&apos;t send this.</p> : (
                  <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
                    {!isShop ? (
                      <><CopyReply text={lead.body!} />{lead.url && <Button variant="secondary" nativeButton={false} render={<a href={lead.url} target="_blank" rel="noopener noreferrer" />}>Open the post</Button>}</>
                    ) : sender.canSend ? (
                      <SendForm id={lead.id} next={next} to={emails[0]} from={sender.from!} />
                    ) : (
                      <div className="flex w-full flex-col items-start gap-3"><p className="text-muted-foreground">The CRM can&apos;t send this until the sender details are complete.</p><Button nativeButton={false} render={<Link href={SENDER_PAGE} />}>Sender details</Button></div>
                    )}
                    {isShop && sender.footer && (
                      <Button variant="secondary" nativeButton={false} render={<a href={`mailto:${emails[0]}?subject=${encodeURIComponent(lead.subject!)}&body=${encodeURIComponent(full.replaceAll("\n", "\r\n"))}`} />}>Open in my mail program</Button>
                    )}
                    {(!isShop || sender.footer) && <MarkSentForm id={lead.id} next={next} />}
                  </div>
                ))}
                {lead.sentAt ? <p className="text-success">Sent from the CRM to {lead.sentTo}</p>
                  : canWrite && (view === "sent" || view === "approved") && <UndoForm id={lead.id} label={view === "sent" ? "Not sent after all" : "Back to review"} />}
              </>
            )}
          </section>
        )}
      </div>
    </article>
  )
}

function Reasons({ lead }: { lead: FullLead }) {
  const points: [string, number, number][] = [["Need", (lead.need ?? 0) * 10, 40], ["Fit", Math.round((lead.fit ?? 0) * 6.25), 25], ["Proof", Math.round((lead.proof ?? 0) * 3.75), 15], ["Reachable", lead.reachable ?? 0, 20]]
  return (
    <section className="flex flex-col gap-3">
      <h3 className="font-medium">Why this score</h3>
      <p className="max-w-prose leading-relaxed">{lead.problem}</p>
      {((lead.evidence ?? []) as Evidence[]).map((e, i) => {
        const page = lead.pages.find((p) => p.id === e.page_id)
        return (
          <blockquote key={i} className="max-w-prose border-l-2 border-border pl-3 break-words text-muted-foreground">
            “{e.quote}”{" "}
            <cite className="text-xs whitespace-nowrap not-italic">
              {page?.kind === "SITE" ? <a className="underline" href={page.url} target="_blank" rel="noopener noreferrer">their website</a> : page?.kind === "SEARCH" ? "web search" : lead.kind === "POST" ? "the post" : "our check"}
            </cite>
          </blockquote>
        )
      })}
      <dl className="max-w-sm space-y-1.5 pt-1 text-xs text-muted-foreground">
        {points.map(([label, got, of]) => (
          <div key={label} className="grid grid-cols-[5rem_1fr_3.5rem] items-center gap-2">
            <dt>{label}</dt>
            <dd className="contents">
              <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full bg-primary" style={{ width: `${(got / of) * 100}%` }} /></span>
              <span className="text-right tabular-nums">{got} of {of}</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
