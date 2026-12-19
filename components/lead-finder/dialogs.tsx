"use client"

import * as React from "react"
import { useSearchParams } from "next/navigation"
import { PlusIcon, RadarIcon } from "lucide-react"

import { FormAlert } from "@/components/forms/form-alert"
import { FormField } from "@/components/forms/form-field"
import { SelectField } from "@/components/forms/select-field"
import { TextareaField } from "@/components/forms/textarea-field"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { addLeadAction } from "@/lib/actions/lead-finder"
import { cn } from "@/lib/utils"

const networks = [["facebook", "Facebook"], ["instagram", "Instagram"], ["linkedin", "LinkedIn"], ["x", "X"], ["reddit", "Reddit"], ["other", "Other"]].map(([value, label]) => ({ value, label }))

export function AddLeadDialog({ places, aiOn }: { places: { value: string; label: string }[]; aiOn: boolean }) {
  const [state, action, pending] = React.useActionState(addLeadAction, undefined)
  const v = state?.values ?? {}
  const [kind, setKind] = React.useState<"SHOP" | "POST">(v.kind === "POST" ? "POST" : "SHOP")
  const [place, setPlace] = React.useState(v.place || "karachi")
  // Adding opens the new lead, which changes the address: the dialog stays open only for the lead it was opened on.
  const lead = useSearchParams().get("lead")
  const [openOn, setOpenOn] = React.useState<string | null | undefined>(undefined)
  return (
    <Dialog open={openOn !== undefined && openOn === lead} onOpenChange={(open) => setOpenOn(open ? lead : undefined)}>
      <DialogTrigger render={<Button />}><PlusIcon data-icon="inline-start" />Add lead</DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add a lead</DialogTitle>
          <DialogDescription>A business you found yourself, or a post from someone asking for help. It starts under New.</DialogDescription>
        </DialogHeader>
        <div role="tablist" aria-label="Kind of lead" className="flex gap-1 rounded-lg bg-muted p-1">
          {([["SHOP", "Business"], ["POST", "Post"]] as const).map(([value, label]) => (
            <button
              key={value} type="button" role="tab" aria-selected={kind === value} onClick={() => setKind(value)}
              className={cn("flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors", kind === value ? "bg-background shadow-xs" : "text-muted-foreground hover:text-foreground")}
            >
              {label}
            </button>
          ))}
        </div>
        <form action={action} className="flex flex-col gap-4">
          <input type="hidden" name="kind" value={kind} />
          {kind === "SHOP" ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2"><FormField label="Business name" name="name" required maxLength={200} defaultValue={v.name} /></div>
              <FormField label="Type" name="category" placeholder="Clothing store" defaultValue={v.category} />
              <PlaceField places={places} value={place} onChange={setPlace} countryCode={v.countryCode} />
              <FormField label="Email" name="email" type="email" optional defaultValue={v.email} />
              <FormField label="Phone" name="phone" type="tel" optional defaultValue={v.phone} />
              <FormField label="Website" name="website" optional placeholder="example.com" defaultValue={v.website} />
              <FormField label="Address" name="address" optional defaultValue={v.address} />
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField label="Network" name="network" id="add-network" value={v.network || "facebook"} items={networks} />
              <FormField label="Date posted" name="postedAt" type="date" optional defaultValue={v.postedAt} />
              <div className="sm:col-span-2"><FormField label="Link to the post" name="url" type="url" required placeholder="https://" defaultValue={v.url} /></div>
              <div className="sm:col-span-2"><FormField label="Username" name="author" optional defaultValue={v.author} /></div>
              <div className="sm:col-span-2"><TextareaField label="What the post says" name="text" required className="min-h-32" defaultValue={v.text} /></div>
            </div>
          )}
          {aiOn && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="judge" className="size-4 accent-primary" />
              Judge it with AI after adding (takes a few seconds)
            </label>
          )}
          {state?.error && <FormAlert tone="error">{state.error}</FormAlert>}
          <div><Button type="submit" disabled={pending}>{pending ? "Adding…" : "Add lead"}</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Holds the search tools, rendered on the server and passed in. */
export function FindLeadsDialog({ running, children }: { running: boolean; children: React.ReactNode }) {
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="secondary" />}><RadarIcon data-icon="inline-start" />{running ? "Finding leads…" : "Find leads"}</DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Find leads</DialogTitle>
          <DialogDescription>Your own search, run in the background. Colleagues can run theirs at the same time without touching yours. You can close this and keep working.</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  )
}

/** A city from the list, a country, or somewhere else by its two-letter code. Email stays blocked outside Pakistan, the UK and the US. */
function PlaceField({ places, value, onChange, countryCode }: { places: { value: string; label: string }[]; value: string; onChange: (v: string) => void; countryCode?: string }) {
  const items = [...places, { value: "other", label: "Somewhere else" }]
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="add-place" className="text-sm font-medium">Place</label>
      <select id="add-place" name="place" value={value} onChange={(e) => onChange(e.target.value)} className="h-10 rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {items.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
      </select>
      {value === "other" && <FormField label="Country code" name="countryCode" required maxLength={2} placeholder="AE" defaultValue={countryCode} hint="Two letters. Emails stay blocked until that country's rules are checked." />}
    </div>
  )
}
