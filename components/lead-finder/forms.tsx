"use client"

import * as React from "react"
import { useFormStatus } from "react-dom"
import { usePathname, useRouter, useSearchParams } from "next/navigation"

import { FormAlert } from "@/components/forms/form-alert"
import { FormField } from "@/components/forms/form-field"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { runFinderJob, saveFinderSender } from "@/lib/actions/lead-finder"

/** Where to come back to after starting or stopping a job. */
function Back() {
  const pathname = usePathname()
  const params = useSearchParams()
  return <input type="hidden" name="back" value={`${pathname}?${params}`} />
}

function JobSubmit({ name, primary, disabled, children }: { name: string; primary?: boolean; disabled?: boolean; children: React.ReactNode }) {
  const { pending } = useFormStatus()
  return <Button type="submit" name="job" value={name} variant={primary ? "default" : "secondary"} disabled={disabled || pending}>{children}</Button>
}

export function JobButton(props: React.ComponentProps<typeof JobSubmit>) {
  return <form action={runFinderJob}><Back /><JobSubmit {...props} /></form>
}

export function GetMoreForm({ places, place, disabled }: { places: { value: string; label: string }[]; place: string; disabled: boolean }) {
  return (
    <form action={runFinderJob} className="flex flex-wrap items-center gap-2">
      <Back />
      <Select key={place} name="place" items={places} defaultValue={place}>
        <SelectTrigger aria-label="City" className="h-9! min-w-64"><SelectValue /></SelectTrigger>
        <SelectContent>{places.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectContent>
      </Select>
      <JobSubmit name="more" primary disabled={disabled}>Find shops</JobSubmit>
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
