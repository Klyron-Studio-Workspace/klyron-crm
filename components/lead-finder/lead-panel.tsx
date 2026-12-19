import Link from "next/link"
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react"

import { AiButtons, ContactsForm, CopyReply, DeleteLead, DetailsForm, MarkSent, MessageForm, NoteForm, OwnerControl, PanelShell, ScoreForm, SendBox, StatusControl } from "@/components/lead-finder/panel-sections"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import type { CurrentUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { formatDateTime } from "@/lib/format"
import { AREAS, areaItems, COUNTRIES, type AreaKey } from "@/lib/lead-finder/areas"
import { blockReason, emailsOf, getSender, type FullLead } from "@/lib/lead-finder/leads"
import { historyOf } from "@/lib/lead-finder/manage"
import { canTake, canWork, notYours } from "@/lib/lead-finder/owners"
import { ageDays, footer, type Evidence } from "@/lib/lead-finder/rules"
import { STATUS_KEYS, STATUSES, statusOf, type Status } from "@/lib/lead-finder/status"

const SENDER = "/productivity/lead-finder?view=sender"

type Props = { lead: FullLead; user: CurrentUser; canWrite: boolean; aiOn: boolean; closeHref: string; prevHref: string | null; nextHref: string | null; back: string }

/** One plain sentence: what to do with this lead now. */
function nextStep(lead: FullLead, status: Status, blocked: string | null, canSend: boolean, aiOn: boolean): string {
  const isShop = lead.kind === "SHOP"
  switch (status) {
    case "new":
      return `Decide if it's worth contacting: set a score and write the message yourself${aiOn ? ", or press Judge with AI" : ""}. If it isn't, move it to Not a fit.`
    case "review":
      if (blocked) return `It can't be approved: ${blocked}. Move it to Not a fit, or fix the contacts.`
      return lead.body ? "Read the message, change anything you like, then press Save and approve. Or move it to Not a fit." : `Write the message${aiOn ? ", or press Write message with AI" : ""}. Then approve it.`
    case "approved":
      if (blocked) return `Don't send this: ${blocked}.`
      return isShop ? (canSend ? "Press Send email. Or send it from your own mail program and press I sent it myself." : "Finish the sender details, then send it.") : "Copy the reply, post it from your own account, then press I sent it myself."
    case "sent":
      return lead.sentAt ? `Emailed from the CRM to ${lead.sentTo}. Add a note when they answer.` : "Marked as sent by hand. Add a note when they answer."
    case "notfit":
      return "Ruled out. Move it back if you change your mind."
    case "never":
      return "Blocked for good. Nobody can contact it from the CRM."
  }
}

const placeLabel = (lead: FullLead) => (lead.area ? `${AREAS[lead.area as AreaKey]?.label ?? lead.area}, ${COUNTRIES[lead.country ?? ""] ?? lead.country}` : COUNTRIES[lead.country ?? ""] ?? lead.country ?? "")

export async function LeadPanel({ lead, user, canWrite: teamCanWrite, aiOn, closeHref, prevHref, nextHref, back }: Props) {
  const isShop = lead.kind === "SHOP"
  const status = statusOf(lead)
  if (status === "expired") return null
  // A colleague's lead is look only: every control below follows canWrite.
  const canWrite = teamCanWrite && canWork(user, lead)
  const [owner, people] = await Promise.all([
    lead.ownerId ? db.user.findUnique({ where: { id: lead.ownerId }, select: { name: true } }) : null,
    canWrite ? db.user.findMany({ where: { role: { not: "CLIENT" }, id: { not: lead.ownerId ?? "" } }, orderBy: { name: "asc" }, select: { id: true, name: true } }) : [],
  ])
  const ownerName = lead.ownerId === user.id ? "You" : owner?.name ?? "Unassigned"
  const details = { name: lead.name, category: lead.category.replaceAll("_", " "), address: lead.address ?? "", website: lead.website ?? "", url: lead.url ?? "", author: lead.author ?? "", text: lead.text ?? "", postedAt: lead.postedAt?.toISOString().slice(0, 10) ?? "", place: lead.area ?? lead.country ?? "" }
  const [blocked, sender, history] = await Promise.all([blockReason(lead), getSender(user.name, lead), historyOf(lead.id, lead)])
  const emails = emailsOf(lead)
  const age = isShop ? null : ageDays(lead.postedAt)
  const shown = lead.myScore ?? lead.score
  const sendTo = lead.contacts.find((c) => c.id === lead.sendToId)?.value ?? ""
  const messageOpen = ["new", "review", "notfit", "approved"].includes(status)
  const full = isShop && sender.footer ? `${lead.body}\n\n${sender.footer}` : (lead.body ?? "")
  const places = [...areaItems, ...Object.entries(COUNTRIES).map(([value, label]) => ({ value, label: `${label} (another city)` }))]
  const moveOptions = STATUS_KEYS.filter((s) => s !== status).map((s) => ({ value: s, label: STATUSES[s].label }))
  const locked = !canWrite ? null : status === "never" ? "Blocked for good. This can't be undone." : status === "sent" && lead.sentAt ? "The CRM emailed this lead, so it stays in Sent." : null
  const links: [string, string | null][] = isShop ? [["Website", lead.website], ["Social page", lead.url]] : [["Open the post", lead.url]]

  return (
    <PanelShell title={lead.name} description={`${STATUSES[status].label}. ${nextStep(lead, status, blocked, sender.canSend, aiOn)}`} closeHref={closeHref}>
      <header className="flex flex-col gap-4 px-5 pt-5 pb-5 sm:px-6">
        <div className="flex items-center gap-1 pr-10 text-muted-foreground">
          <Button variant="ghost" size="icon-sm" aria-label="Previous lead" disabled={!prevHref} nativeButton={false} render={prevHref ? <Link href={prevHref} scroll={false} /> : <span />}><ChevronLeftIcon /></Button>
          <Button variant="ghost" size="icon-sm" aria-label="Next lead" disabled={!nextHref} nativeButton={false} render={nextHref ? <Link href={nextHref} scroll={false} /> : <span />}><ChevronRightIcon /></Button>
          <Badge variant="neutral" className="ml-1">{STATUSES[status].label}</Badge>
          {lead.verdict && <Badge variant={lead.verdict === "CONTACT" ? "success" : lead.verdict === "UNSURE" ? "warning" : "neutral"}>AI: {lead.verdict.toLowerCase()}{lead.score !== null && ` · ${lead.score}`}</Badge>}
        </div>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-heading text-xl font-semibold tracking-tight text-balance break-words">{lead.name}</h2>
            <p className="mt-1 text-muted-foreground">
              {isShop ? [lead.category.replaceAll("_", " "), placeLabel(lead)].filter(Boolean).join(", ") : `${lead.category} post${lead.author ? ` by ${lead.author}` : ""}, ${age === null ? "date unknown" : age === 0 ? "posted today" : `posted ${age} day${age === 1 ? "" : "s"} ago`}`}
            </p>
            <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
              {links.map(([label, url]) => url && /^https?:\/\//.test(url) && <a key={label} href={url} target="_blank" rel="noopener noreferrer" className="text-primary-strong underline-offset-4 hover:underline">{label}</a>)}
              {lead.company && <a href={`https://find-and-update.company-information.service.gov.uk/company/${lead.company}`} target="_blank" rel="noopener noreferrer" className="text-primary-strong underline-offset-4 hover:underline">Company {lead.company}</a>}
            </p>
          </div>
          <p className="shrink-0 text-right text-xs text-muted-foreground">
            <span className="block font-heading text-3xl leading-none font-semibold text-foreground tabular-nums">{shown ?? "–"}</span>
            {shown === null ? "not scored" : lead.myScore !== null ? "your score" : "AI's score"}
          </p>
        </div>
        <div role="status" className={`rounded-lg px-4 py-3 ${blocked && status !== "never" ? "bg-destructive-tint text-primary-strong" : "bg-primary-tint"}`}>
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Next step</p>
          <p className="mt-0.5 text-foreground">{nextStep(lead, status, blocked, sender.canSend, aiOn)}</p>
        </div>
        <OwnerControl id={lead.id} owner={ownerName} canTake={teamCanWrite && canTake(user, lead)} canGive={canWrite} people={people} />
        {teamCanWrite && !canWrite && lead.ownerId && <p className="text-muted-foreground">{notYours(owner?.name ?? null)} You can look, but not change it.</p>}
        {canWrite && <StatusControl id={lead.id} stage={lead.stage} current={STATUSES[status].label} options={moveOptions} locked={locked} />}
        {canWrite && aiOn && status !== "never" && status !== "sent" && <AiButtons id={lead.id} canDraft={status !== "approved"} />}
      </header>

      {messageOpen && (
        <MessageForm
          key={`${lead.id}:${lead.subject ?? ""}:${lead.body ?? ""}`} id={lead.id} isShop={isShop} subject={lead.subject ?? ""} body={lead.body ?? ""}
          canEdit={canWrite} canApprove={status !== "approved" && !blocked}
          approveNote={status !== "approved" && blocked ? `Can't approve: ${blocked}.` : null}
          footer={isShop && (
            <div className="text-xs leading-relaxed text-muted-foreground">
              <p className="font-medium text-foreground">Added below your message</p>
              <p className="mt-1 whitespace-pre-line">{sender.footer ?? footer(user.name, "(postal address missing)", lead.country, Boolean(lead.addedById))}</p>
              {!sender.footer && <Link href={SENDER} className="mt-1 inline-block text-primary-strong underline-offset-4 hover:underline">Set up sender details</Link>}
            </div>
          )}
        />
      )}
      {status === "approved" && canWrite && !blocked && lead.body && (
        <section className="flex flex-col gap-3 border-t border-border px-5 py-5 sm:px-6">
          <h3 className="font-heading font-semibold">Send</h3>
          {isShop ? (
            sender.canSend && emails[0] ? <SendBox id={lead.id} to={emails[0]} from={sender.from!} /> : (
              <div className="flex flex-col items-start gap-2"><p className="text-muted-foreground">{emails[0] ? "The CRM can't send this until the sender details are complete." : "There's no email address. Add one under Contacts."}</p>{emails[0] && <Button variant="secondary" nativeButton={false} render={<Link href={SENDER} />}>Sender details</Button>}</div>
            )
          ) : (
            <div className="flex flex-wrap gap-2"><CopyReply text={lead.body} />{lead.url && <Button variant="secondary" nativeButton={false} render={<a href={lead.url} target="_blank" rel="noopener noreferrer" />}>Open the post</Button>}</div>
          )}
          <div className="flex flex-wrap items-start gap-2 border-t border-border pt-3">
            {isShop && sender.footer && emails[0] && (
              <Button variant="secondary" nativeButton={false} render={<a href={`mailto:${emails[0]}?subject=${encodeURIComponent(lead.subject ?? "")}&body=${encodeURIComponent(full.replaceAll("\n", "\r\n"))}`} />}>Open in my mail program</Button>
            )}
            <MarkSent id={lead.id} stage={lead.stage} />
          </div>
        </section>
      )}
      {status === "sent" && lead.body && (
        <section className="flex flex-col gap-2 border-t border-border px-5 py-5 sm:px-6">
          <h3 className="font-heading font-semibold">{isShop ? lead.subject : "Your reply"}</h3>
          <p className="max-w-prose leading-relaxed break-words whitespace-pre-line">{full}</p>
        </section>
      )}

      <section className="flex flex-col gap-4 border-t border-border px-5 py-5 sm:px-6">
        <h3 className="font-heading font-semibold">Score</h3>
        <ScoreForm key={`${lead.id}:${lead.myScore ?? ""}:${lead.myReason ?? ""}`} id={lead.id} myScore={lead.myScore} myReason={lead.myReason ?? ""} canWrite={canWrite && status !== "never"} />
        {lead.assessedAt ? <AiReasons lead={lead} /> : <p className="text-muted-foreground">The AI hasn&apos;t judged this lead.</p>}
      </section>

      <ContactsForm key={`${lead.id}-${lead.contacts.map((c) => c.id).join()}`} id={lead.id} emails={lead.contacts.filter((c) => c.kind === "EMAIL").map((c) => c.value)} phones={lead.contacts.filter((c) => c.kind === "PHONE").map((c) => c.value)} sendTo={sendTo} canWrite={canWrite && status !== "never"} />
      <DetailsForm
        key={`${lead.id}:${JSON.stringify(details)}`} id={lead.id} isShop={isShop} places={places} canWrite={canWrite} details={details}
      />

      <section className="flex flex-col gap-4 border-t border-border px-5 py-5 sm:px-6">
        <h3 className="font-heading font-semibold">Notes and history</h3>
        {lead.notes && <p className="leading-relaxed break-words whitespace-pre-line">{lead.notes}</p>}
        {canWrite && <NoteForm id={lead.id} />}
        {history.length > 0 && (
          <ol className="flex flex-col gap-2 border-l border-border pl-4 text-xs">
            {history.map((h, i) => (
              <li key={i}><span className="text-foreground">{h.what}</span> <span className="text-muted-foreground">· {h.who}, {formatDateTime(h.at)}</span></li>
            ))}
          </ol>
        )}
        {canWrite && <DeleteLead id={lead.id} back={back} />}
      </section>
    </PanelShell>
  )
}

function AiReasons({ lead }: { lead: FullLead }) {
  const points: [string, number, number][] = [["Need", (lead.need ?? 0) * 10, 40], ["Fit", Math.round((lead.fit ?? 0) * 6.25), 25], ["Proof", Math.round((lead.proof ?? 0) * 3.75), 15], ["Reachable", lead.reachable ?? 0, 20]]
  return (
    <div className="flex flex-col gap-3 rounded-lg bg-surface p-4">
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">What the AI thought{lead.score !== null && `: ${lead.score} out of 100`}</p>
      {lead.problem && <p className="max-w-prose leading-relaxed">{lead.problem}</p>}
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
    </div>
  )
}
