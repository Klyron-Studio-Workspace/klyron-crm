"use client"

import * as React from "react"
import { useRouter } from "next/navigation"

import { FormAlert } from "@/components/forms/form-alert"
import { FormField } from "@/components/forms/form-field"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { saveFinderSender, startSearchAction, stopSearchAction } from "@/lib/actions/lead-finder"
import type { FormState } from "@/lib/actions/state"
import { useToast } from "@/components/ui/toast"

/** Starts or stops a search; the answer shows as a toast. */
function useSearchAction(action: typeof startSearchAction) {
  const toast = useToast()
  return React.useActionState<FormState | undefined, FormData>(async (prev, data) => {
    const answer = await action(prev, data)
    if (answer?.error) toast.add({ type: "error", title: "Nothing started", description: answer.error })
    else if (answer?.message) toast.add({ type: "success", title: answer.message })
    return answer
  }, undefined)
}

/** Why a button is greyed out, right under it. */
const Why = ({ children }: { children: React.ReactNode }) => (children ? <p className="text-xs text-muted-foreground">{children}</p> : null)

export function SearchButton({ kind, disabled, why, children }: { kind: "reddit" | "judge"; disabled?: boolean; why?: string | null; children: React.ReactNode }) {
  const [, action, pending] = useSearchAction(startSearchAction)
  return (
    <form action={action} className="flex flex-col items-start gap-1">
      <input type="hidden" name="kind" value={kind} />
      <Button type="submit" variant="secondary" disabled={disabled || pending}>{pending ? "Starting…" : children}</Button>
      <Why>{disabled && why}</Why>
    </form>
  )
}

export function FindShopsForm({ places, place, disabled, why }: { places: { value: string; label: string }[]; place: string; disabled: boolean; why?: string | null }) {
  const [, action, pending] = useSearchAction(startSearchAction)
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="kind" value="shops" />
      <div className="flex flex-wrap items-center gap-2">
        <Select key={place} name="place" items={places} defaultValue={place}>
          <SelectTrigger aria-label="City" className="h-9! min-w-64"><SelectValue /></SelectTrigger>
          <SelectContent>{places.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectContent>
        </Select>
        <Button type="submit" disabled={disabled || pending}>{pending ? "Starting…" : "Find shops"}</Button>
      </div>
      <Why>{disabled && why}</Why>
    </form>
  )
}

export function StopSearch({ id, label = "Stop" }: { id: string; label?: string }) {
  const [, action, pending] = useSearchAction(stopSearchAction)
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="secondary" size="sm" disabled={pending}>{pending ? "Stopping…" : label}</Button>
    </form>
  )
}

/** Keeps the progress numbers moving while a search runs. */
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
