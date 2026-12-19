"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { CheckIcon, CopyIcon, LoaderIcon, PlusIcon, SparklesIcon, Trash2Icon, XIcon } from "lucide-react"

import { FormAlert } from "@/components/forms/form-alert"
import { FormField } from "@/components/forms/form-field"
import { SelectField } from "@/components/forms/select-field"
import { TextareaField } from "@/components/forms/textarea-field"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet"
import { useToast } from "@/components/ui/toast"
import type { FormState } from "@/lib/actions/state"
import {
  addNoteAction, deleteLeadAction, draftOneAction, emailFoundLead, judgeOneAction, moveLeadAction,
  saveContactsAction, saveDetailsAction, saveMessageAction, saveScoreAction, giveLeadAction, takeLeadAction,
} from "@/lib/actions/lead-finder"
import { cn } from "@/lib/utils"

type Action = (state: FormState, f: FormData) => Promise<FormState>
const Hidden = (fields: Record<string, string>) => Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)

/**
 * An action whose answer shows as a toast. Errors also stay under the form until the next try.
 * `submit` goes on the form's onSubmit instead of `action`, so React doesn't clear what was typed when a save fails.
 */
function useSaved(action: Action) {
  const toast = useToast()
  // The toast shows when the save answers, so it survives the form being remounted with the new values.
  const [state, run, pending] = React.useActionState<FormState | undefined, FormData>(async (prev, data) => {
    const answer = await action(prev, data)
    if (answer?.ok && answer.message) toast.add({ type: "success", title: answer.message })
    return answer
  }, undefined)
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const data = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter)
    React.startTransition(() => run(data))
  }
  return { state, run, submit, pending }
}

const Section = ({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) => (
  <section className="flex flex-col gap-4 border-t border-border px-5 py-5 sm:px-6">
    <div className="flex items-center justify-between gap-3"><h3 className="font-heading font-semibold">{title}</h3>{aside}</div>
    {children}
  </section>
)

/** The panel itself. Closing it takes `lead` out of the address. */
export function PanelShell({ title, description, closeHref, children }: { title: string; description: string; closeHref: string; children: React.ReactNode }) {
  const router = useRouter()
  return (
    <Sheet open onOpenChange={(open) => { if (!open) router.replace(closeHref, { scroll: false }) }}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 data-[side=right]:sm:max-w-2xl">
        <SheetTitle className="sr-only">{title}</SheetTitle>
        <SheetDescription className="sr-only">{description}</SheetDescription>
        {children}
      </SheetContent>
    </Sheet>
  )
}

export function StatusControl({ id, stage, current, options, locked }: { id: string; stage: string; current: string; options: { value: string; label: string }[]; locked: string | null }) {
  const { state, submit, pending } = useSaved(moveLeadAction)
  const [to, setTo] = React.useState<string | null>(null)
  if (locked) return <p className="text-sm text-muted-foreground">{locked}</p>
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <Hidden id={id} seenStage={stage} />
      <div className="flex flex-wrap items-center gap-2">
        <Select name="to" items={options} value={to} onValueChange={(value: string | null) => setTo(value)}>
          <SelectTrigger aria-label="Move this lead to" className="h-9! min-w-44"><SelectValue placeholder={`${current}. Move to…`} /></SelectTrigger>
          <SelectContent>{options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
        </Select>
        {to === "notfit" && <Input name="reason" aria-label="Why it isn't a fit" placeholder="Why? (optional)" maxLength={120} className="h-9 w-48" />}
        <Button
          type="submit" disabled={!to || pending}
          onClick={(e) => { if (to === "never" && !confirm("Never contact this lead again? Every email, phone number and website we hold for it is blocked for good. This can't be undone.")) e.preventDefault() }}
        >
          {pending ? "Moving…" : "Move"}
        </Button>
      </div>
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
    </form>
  )
}

type Details = { name: string; category: string; address: string; website: string; url: string; author: string; text: string; postedAt: string; place: string }

export function DetailsForm({ id, isShop, details, places, canWrite }: { id: string; isShop: boolean; details: Details; places: { value: string; label: string }[]; canWrite: boolean }) {
  const { state, submit, pending } = useSaved(saveDetailsAction)
  const field = (label: string, name: keyof Details, extra: Omit<React.ComponentProps<typeof FormField>, "label" | "name"> = {}) =>
    <FormField label={label} name={name} defaultValue={details[name]} disabled={!canWrite} {...extra} />
  return (
    <Section title="Details">
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <Hidden id={id} />
        {isShop ? (
          <>
            <div className="sm:col-span-2">{field("Name", "name", { required: true, maxLength: 200 })}</div>
            {field("Type", "category", { hint: "Such as clothing store or jewellery." })}
            <SelectField label="Place" name="place" id={`place-${id}`} value={details.place} items={places} />
            <div className="sm:col-span-2">{field("Address", "address", { optional: true, maxLength: 500 })}</div>
            {field("Website", "website", { optional: true, placeholder: "example.com" })}
            {field("Social page", "url", { optional: true, placeholder: "https://" })}
          </>
        ) : (
          <>
            <div className="sm:col-span-2">{field("Title", "name", { required: true, maxLength: 200 })}</div>
            {field("Link to the post", "url", { placeholder: "https://" })}
            {field("Username", "author", { optional: true })}
            {field("Date posted", "postedAt", { type: "date", optional: true })}
            <div className="sm:col-span-2"><TextareaField label="What the post says" name="text" defaultValue={details.text} disabled={!canWrite} className="min-h-32" /></div>
          </>
        )}
        {state?.error && <div className="sm:col-span-2"><FormAlert tone="error">{state.error}</FormAlert></div>}
        {canWrite && <div className="sm:col-span-2"><Button type="submit" variant="secondary" disabled={pending}>{pending ? "Saving…" : "Save details"}</Button></div>}
      </form>
    </Section>
  )
}

export function ContactsForm({ id, emails, phones, sendTo, canWrite }: { id: string; emails: string[]; phones: string[]; sendTo: string; canWrite: boolean }) {
  const { state, submit, pending } = useSaved(saveContactsAction)
  const [list, setList] = React.useState({ emails: emails.length ? emails : [""], phones: phones.length ? phones : [""] })
  const [pick, setPick] = React.useState(sendTo || emails[0] || "")
  const row = (kind: "emails" | "phones", value: string, i: number) => (
    <div key={`${kind}-${i}`} className="flex items-center gap-2">
      {kind === "emails" && (
        <input
          type="radio" name="sendTo" value={value} checked={Boolean(value) && pick === value} onChange={() => setPick(value)} disabled={!canWrite || !value}
          aria-label={`Send the message to ${value || "this address"}`} className="size-4 accent-primary"
        />
      )}
      <Input
        name={kind === "emails" ? "email" : "phone"} type={kind === "emails" ? "email" : "tel"} value={value} disabled={!canWrite}
        aria-label={kind === "emails" ? "Email" : "Phone"} placeholder={kind === "emails" ? "name@business.com" : "+44 20 1234 5678"} className="h-9"
        onChange={(e) => { const next = [...list[kind]]; next[i] = e.target.value; if (kind === "emails" && pick === value) setPick(e.target.value); setList({ ...list, [kind]: next }) }}
      />
      {canWrite && (
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove" onClick={() => setList({ ...list, [kind]: list[kind].filter((_, j) => j !== i) })}>
          <XIcon />
        </Button>
      )}
    </div>
  )
  return (
    <Section title="Contacts">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Hidden id={id} />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Emails <span className="font-normal text-muted-foreground">(the ticked one gets the message)</span></legend>
          {list.emails.map((v, i) => row("emails", v, i))}
          {canWrite && <Button type="button" variant="link" className="self-start px-0" onClick={() => setList({ ...list, emails: [...list.emails, ""] })}><PlusIcon data-icon="inline-start" />Add an email</Button>}
        </fieldset>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Phone numbers</legend>
          {list.phones.map((v, i) => row("phones", v, i))}
          {canWrite && <Button type="button" variant="link" className="self-start px-0" onClick={() => setList({ ...list, phones: [...list.phones, ""] })}><PlusIcon data-icon="inline-start" />Add a phone number</Button>}
        </fieldset>
        {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
        {canWrite && <div><Button type="submit" variant="secondary" disabled={pending}>{pending ? "Saving…" : "Save contacts"}</Button></div>}
      </form>
    </Section>
  )
}

type MessageProps = { id: string; isShop: boolean; subject: string; body: string; footer: React.ReactNode; canEdit: boolean; canApprove: boolean; approveNote: string | null; children?: React.ReactNode }

export function MessageForm({ id, isShop, subject, body, footer, canEdit, canApprove, approveNote, children }: MessageProps) {
  const { state, submit, pending } = useSaved(saveMessageAction)
  // The panel remounts this with a new key when a saved message (or an AI draft) arrives.
  const [draft, setDraft] = React.useState({ subject, body })
  return (
    <Section title={isShop ? "Email" : "Reply to the post"} aside={children}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Hidden id={id} />
        {isShop && <FormField label="Subject" name="subject" value={draft.subject} maxLength={80} disabled={!canEdit} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} />}
        <TextareaField
          label="Message" name="body" value={draft.body} disabled={!canEdit}
          onChange={(e) => setDraft({ ...draft, body: e.target.value })}
          className="min-h-52 leading-relaxed"
          hint={<span className={cn("tabular-nums", draft.body.length > 900 && "text-primary-strong")}>{draft.body.length} of 900 characters</span>}
        />
        {footer}
        {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2">
            {canApprove && <Button type="submit" name="do" value="approve" disabled={pending}>Save and approve</Button>}
            <Button type="submit" name="do" value="save" variant="secondary" disabled={pending}>{pending ? "Saving…" : "Save message"}</Button>
            {approveNote && <p className="text-sm text-muted-foreground">{approveNote}</p>}
          </div>
        )}
      </form>
    </Section>
  )
}

export function SendBox({ id, to, from }: { id: string; to: string; from: string }) {
  const { state, submit, pending } = useSaved(emailFoundLead)
  const [asking, setAsking] = React.useState(false)
  return (
    <form onSubmit={submit} className="flex w-full flex-col items-start gap-3">
      <Hidden id={id} />
      <p className="text-sm break-all text-muted-foreground">To <span className="text-foreground">{to}</span>, from <span className="text-foreground">{from}</span></p>
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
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

export function CopyReply({ text }: { text: string }) {
  const [copied, setCopied] = React.useState(false)
  return (
    <Button type="button" variant="secondary" onClick={async () => { await navigator.clipboard.writeText(text); setCopied(true) }}>
      {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
      <span aria-live="polite">{copied ? "Copied" : "Copy reply"}</span>
    </Button>
  )
}

/** "Mark as sent", for messages sent by hand. */
export function MarkSent({ id, stage }: { id: string; stage: string }) {
  const { state, submit, pending } = useSaved(moveLeadAction)
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <Hidden id={id} to="sent" seenStage={stage} />
      <Button type="submit" variant="secondary" disabled={pending}>I sent it myself</Button>
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
    </form>
  )
}

export function ScoreForm({ id, myScore, myReason, canWrite }: { id: string; myScore: number | null; myReason: string; canWrite: boolean }) {
  const { state, submit, pending } = useSaved(saveScoreAction)
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <Hidden id={id} />
      <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
        <FormField label="Your score" name="score" type="number" min={0} max={100} step={1} inputMode="numeric" placeholder="0 to 100" defaultValue={state?.values?.score ?? myScore ?? ""} disabled={!canWrite} optional />
        <FormField label="Why" name="reason" maxLength={500} defaultValue={state?.values?.reason ?? myReason} disabled={!canWrite} optional hint="Leave the score empty to use the AI's again." />
      </div>
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
      {canWrite && <div><Button type="submit" variant="secondary" disabled={pending}>{pending ? "Saving…" : "Save score"}</Button></div>}
    </form>
  )
}

export function NoteForm({ id }: { id: string }) {
  const { state, submit, pending } = useSaved(addNoteAction)
  const form = React.useRef<HTMLFormElement>(null)
  React.useEffect(() => { if (state?.ok) form.current?.reset() }, [state])
  return (
    <form ref={form} onSubmit={submit} className="flex flex-col gap-2">
      <Hidden id={id} />
      <TextareaField label="Add a note" name="note" maxLength={2000} className="min-h-20" />
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
      <div><Button type="submit" variant="secondary" disabled={pending}>{pending ? "Adding…" : "Add note"}</Button></div>
    </form>
  )
}

/** Runs the AI on this one lead. Small and to the side: the person decides, the AI helps when asked. */
export function AiButtons({ id, canDraft }: { id: string; canDraft: boolean }) {
  const toast = useToast()
  const [busy, setBusy] = React.useState<"judge" | "draft" | null>(null)
  const router = useRouter()
  const run = async (what: "judge" | "draft") => {
    setBusy(what)
    const f = new FormData()
    f.set("id", id)
    const result = await (what === "judge" ? judgeOneAction : draftOneAction)(undefined, f)
    setBusy(null)
    if (result?.error) toast.add({ type: "error", title: what === "judge" ? "The AI couldn't judge it" : "The AI couldn't write it", description: result.error })
    else { toast.add({ type: "success", title: result?.message ?? "Done" }); router.refresh() }
  }
  const icon = (what: "judge" | "draft") => (busy === what ? <LoaderIcon data-icon="inline-start" className="animate-spin" /> : <SparklesIcon data-icon="inline-start" />)
  return (
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => run("judge")}>{icon("judge")}Judge with AI</Button>
      {canDraft && <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => run("draft")}>{icon("draft")}Write message with AI</Button>}
    </div>
  )
}

export function DeleteLead({ id, back }: { id: string; back: string }) {
  const { state, submit, pending } = useSaved(deleteLeadAction)
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <Hidden id={id} back={back} />
      <Button
        type="submit" variant="ghost" size="sm" disabled={pending} className="self-start text-muted-foreground"
        onClick={(e) => { if (!confirm("Delete this lead? A later search may find it again. To keep it away for good, use Never contact instead.")) e.preventDefault() }}
      >
        <Trash2Icon data-icon="inline-start" />Delete lead
      </Button>
      {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
    </form>
  )
}

/** Who owns the lead, with Take it for Unassigned leads and Give to… for the owner (or an Owner or Admin). */
export function OwnerControl({ id, owner, canTake, canGive, people }: { id: string; owner: string; canTake: boolean; canGive: boolean; people: { id: string; name: string }[] }) {
  const take = useSaved(takeLeadAction)
  const give = useSaved(giveLeadAction)
  const [to, setTo] = React.useState("")
  const error = take.state?.error ?? give.state?.error
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto"><span className="text-muted-foreground">Owner: </span><span className="font-medium">{owner}</span></p>
        {canTake && (
          <form onSubmit={take.submit}>
            <input type="hidden" name="id" value={id} />
            <Button type="submit" size="sm" disabled={take.pending}>{take.pending ? "Taking…" : "Take it"}</Button>
          </form>
        )}
        {canGive && people.length > 0 && (
          <form onSubmit={give.submit} className="flex items-center gap-2">
            <input type="hidden" name="id" value={id} />
            <Select name="to" items={people.map((p) => ({ value: p.id, label: p.name }))} value={to} onValueChange={(v) => setTo(String(v ?? ""))}>
              <SelectTrigger aria-label="Give this lead to" size="sm" className="min-w-36"><SelectValue placeholder="Give to…" /></SelectTrigger>
              <SelectContent>{people.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
            </Select>
            <Button type="submit" size="sm" variant="secondary" disabled={!to || give.pending}>{give.pending ? "Handing over…" : "Hand over"}</Button>
          </form>
        )}
      </div>
      {error && <FormAlert tone="error">{error}</FormAlert>}
    </div>
  )
}
