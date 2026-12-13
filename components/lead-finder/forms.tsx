"use client"

import * as React from "react"
import { useFormStatus } from "react-dom"
import { useRouter, useSearchParams } from "next/navigation"
import { CheckIcon, CopyIcon } from "lucide-react"

import { FormAlert } from "@/components/forms/form-alert"
import { FormField } from "@/components/forms/form-field"
import { SelectField } from "@/components/forms/select-field"
import { TextareaField } from "@/components/forms/textarea-field"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { FILTER_KEYS } from "@/lib/lead-finder/filter-keys"
import { decideFoundLead, emailFoundLead, pasteFoundPost, runFinderJob, saveFinderSender, undoFoundLead } from "@/lib/actions/lead-finder"
import { cn } from "@/lib/utils"

const Hidden = (fields: Record<string, string>) => Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)

/** Sends the open list and its filters along, so deciding on a lead doesn't lose your place. */
function FilterFields() {
  const params = useSearchParams()
  return ["view", ...FILTER_KEYS].map((key) => params.has(key) && <input key={key} type="hidden" name={`f_${key}`} value={params.get(key)!} />)
}

const reasons = ["Already has a good website", "Too small", "Wrong kind of business", "Not a real buyer", "Too old", "The AI got it wrong", "Other"].map((r) => ({ value: r, label: r }))

type ReviewFormProps = { id: string; isShop: boolean; subject: string; body: string; canApprove: boolean; view: string; next: string; children?: React.ReactNode }

export function ReviewForm({ id, isShop, subject, body, canApprove, view, next, children }: ReviewFormProps) {
  const [state, action, pending] = React.useActionState(decideFoundLead, undefined)
  const [draft, setDraft] = React.useState({ subject, body })
  const [reason, setReason] = React.useState<string | null>(null)
  return (
    <form action={action} className="flex flex-col gap-4">
      <Hidden id={id} view={view} next={next} />
      <FilterFields />
      {canApprove && (
        <>
          {isShop ? (
            <FormField label="Subject" name="subject" value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} />
          ) : (
            <Hidden subject={draft.subject} />
          )}
          <TextareaField
            label="Message"
            name="body"
            value={draft.body}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            className="min-h-52 leading-relaxed"
            hint={<span className={cn("tabular-nums", draft.body.length > 900 && "text-primary-strong")}>{draft.body.length} of 900 characters</span>}
          />
        </>
      )}
      {children}
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
        {canApprove && <Button type="submit" name="do" value="approve" disabled={pending}>Approve</Button>}
        <Select name="reason" items={reasons} value={reason} onValueChange={(value: string | null) => setReason(value)}>
          <SelectTrigger aria-label="Reason to reject" className="h-9! min-w-44"><SelectValue placeholder="Reason to reject" /></SelectTrigger>
          <SelectContent>{reasons.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectContent>
        </Select>
        <Button type="submit" variant="secondary" name="do" value="reject" disabled={pending}>Reject</Button>
        <Button
          type="submit" variant="ghost" name="do" value="never" disabled={pending} className="text-muted-foreground sm:ml-auto"
          onClick={(e) => { if (!confirm("Never contact this lead again? This can't be undone.")) e.preventDefault() }}
        >
          Never contact
        </Button>
      </div>
    </form>
  )
}

export function MarkSentForm({ id, next }: { id: string; next: string }) {
  const [state, action, pending] = React.useActionState(decideFoundLead, undefined)
  return (
    <form action={action} className="flex flex-col gap-2">
      <Hidden id={id} view="approved" next={next} />
      <FilterFields />
      <Button type="submit" variant="secondary" name="do" value="sent" disabled={pending}>Mark as sent</Button>
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
    </form>
  )
}

export function SendForm({ id, next, to, from }: { id: string; next: string; to: string; from: string }) {
  const [state, action, pending] = React.useActionState(emailFoundLead, undefined)
  const [asking, setAsking] = React.useState(false)
  return (
    <form action={action} className="flex w-full flex-col items-start gap-3">
      <Hidden id={id} next={next} />
      <FilterFields />
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
      <p className="text-sm break-all text-muted-foreground">To <span className="text-foreground">{to}</span>, from <span className="text-foreground">{from}</span></p>
      {asking ? (
        <div role="group" aria-label="Confirm sending" className="flex flex-wrap items-center gap-2">
          <p className="w-full font-medium">Send this email now? You can&apos;t take it back.</p>
          <Button key="yes" type="submit" autoFocus disabled={pending}>{pending ? "Sending…" : "Yes, send it"}</Button>
          <Button key="no" type="button" variant="secondary" disabled={pending} onClick={() => setAsking(false)}>Cancel</Button>
        </div>
      ) : (
        <Button key="ask" type="button" onClick={() => setAsking(true)}>Send email</Button>
      )}
    </form>
  )
}

export function UndoForm({ id, label }: { id: string; label: string }) {
  return (
    <form action={undoFoundLead}>
      <Hidden id={id} />
      <Button type="submit" variant="link">{label}</Button>
    </form>
  )
}

function JobSubmit({ name, primary, disabled, children }: { name: string; primary?: boolean; disabled?: boolean; children: React.ReactNode }) {
  const { pending } = useFormStatus()
  return <Button type="submit" name="job" value={name} variant={primary ? "default" : "secondary"} disabled={disabled || pending}>{children}</Button>
}

export function JobButton(props: React.ComponentProps<typeof JobSubmit>) {
  return <form action={runFinderJob}><JobSubmit {...props} /></form>
}

export function GetMoreForm({ places, place, disabled }: { places: { value: string; label: string }[]; place: string; disabled: boolean }) {
  return (
    <form action={runFinderJob} className="flex flex-wrap items-center gap-2">
      <Select key={place} name="place" items={places} defaultValue={place}>
        <SelectTrigger aria-label="City" className="h-9! min-w-72"><SelectValue /></SelectTrigger>
        <SelectContent>{places.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectContent>
      </Select>
      <JobSubmit name="more" primary disabled={disabled}>Get more leads</JobSubmit>
    </form>
  )
}

/** Keeps the progress numbers moving while a job runs. */
export function AutoRefresh() {
  const router = useRouter()
  React.useEffect(() => {
    const timer = setInterval(() => router.refresh(), 3000)
    return () => clearInterval(timer)
  }, [router])
  return null
}

export function CopyReply({ text }: { text: string }) {
  const [copied, setCopied] = React.useState(false)
  return (
    <Button type="button" onClick={async () => { await navigator.clipboard.writeText(text); setCopied(true) }}>
      {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
      <span aria-live="polite">{copied ? "Copied" : "Copy reply"}</span>
    </Button>
  )
}

const networks = [["facebook", "Facebook"], ["instagram", "Instagram"], ["linkedin", "LinkedIn"], ["x", "X"], ["reddit", "Reddit"], ["other", "Other"]].map(([value, label]) => ({ value, label }))

export function PastePostForm() {
  const [state, action, pending] = React.useActionState(pasteFoundPost, undefined)
  const v = state?.values ?? {}
  return (
    <form action={action} className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="Network" name="network" id="post-network" value={v.network ?? "facebook"} items={networks} />
        <FormField label="Date posted" name="postedAt" type="date" optional defaultValue={v.postedAt} />
      </div>
      <FormField label="Link to the post" name="url" type="url" required placeholder="https://" defaultValue={v.url} />
      <FormField label="Username" name="author" optional defaultValue={v.author} />
      <TextareaField label="What the post says" name="text" required className="min-h-40" defaultValue={v.text} />
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
      <div><Button type="submit" disabled={pending}>Add to waiting list</Button></div>
    </form>
  )
}

export function SenderForm({ outreachFrom, fallback, canEdit }: { outreachFrom: string; fallback: string | null; canEdit: boolean }) {
  const [state, action, pending] = React.useActionState(saveFinderSender, undefined)
  return (
    <form action={action} className="flex flex-col gap-4">
      <FormField
        label="Send as" name="outreachFrom" type="email" optional disabled={!canEdit}
        defaultValue={state?.values?.outreachFrom ?? outreachFrom}
        hint={`Replies go here too.${fallback ? ` Left empty, emails come from ${fallback}.` : ""}`}
      />
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
      {state?.ok && <FormAlert tone="success">{state.message}</FormAlert>}
      {canEdit && <div><Button type="submit" disabled={pending}>Save</Button></div>}
    </form>
  )
}
