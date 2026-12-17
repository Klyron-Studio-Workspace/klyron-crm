"use client"

import * as React from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { DownloadIcon, SearchIcon, XIcon } from "lucide-react"

import { FilterSelect } from "@/components/leads/lead-filters"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { areaItems, COUNTRIES } from "@/lib/lead-finder/areas"
import { FILTER_KEYS } from "@/lib/lead-finder/filter-keys"

const places = [{ value: "all", label: "All places" }, ...Object.entries(COUNTRIES).map(([value, label]) => ({ value, label: `All ${label}` })), ...areaItems]
const scores = [{ value: "all", label: "Any score" }, ...["50", "60", "70", "80"].map((value) => ({ value, label: `${value} and up` }))]
const ais = [{ value: "all", label: "Any AI opinion" }, { value: "contact", label: "AI says contact" }, { value: "unsure", label: "AI is unsure" }, { value: "skip", label: "AI says skip" }, { value: "none", label: "Not judged by AI" }]
const sources = [{ value: "all", label: "Any source" }, { value: "map", label: "Map search" }, { value: "reddit", label: "Reddit search" }, { value: "hand", label: "Added by hand" }]
const pretty = (type: string) => (type[0].toUpperCase() + type.slice(1)).replaceAll("_", " ")

/** Filters live in the address, so the list, its counts and the Excel file all use the same ones. */
export function FinderFilters({ people, types, exportHref, found }: { people: { id: string; name: string }[]; types: string[]; exportHref: string; found: number }) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const [query, setQuery] = React.useState(params.get("q") ?? "")

  const update = (next: Record<string, string>) => {
    const search = new URLSearchParams(params.toString())
    for (const key of ["lead", "page"]) search.delete(key)
    for (const [key, value] of Object.entries(next)) {
      if (value && value !== "all") search.set(key, value)
      else search.delete(key)
    }
    router.replace(`${pathname}?${search}`, { scroll: false })
  }
  const select = (label: string, param: string, items: { value: string; label: string }[]) => (
    <FilterSelect label={label} param={param} value={params.get(param) ?? "all"} items={items} onChange={(key, value) => update({ [key]: value })} />
  )

  return (
    <div className="flex flex-wrap items-center gap-2">
      <form role="search" className="relative w-full sm:w-auto" onSubmit={(e) => { e.preventDefault(); update({ q: query.trim() }) }}>
        <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" aria-label="Search found leads" placeholder="Search name, address, email" value={query} onChange={(e) => setQuery(e.target.value)} onBlur={() => { if (query.trim() !== (params.get("q") ?? "")) update({ q: query.trim() }) }} className="h-8 w-full pl-8 sm:w-60" />
      </form>
      {/* Whose leads: your own unless you pick otherwise. "mine" is the default, so it isn't kept in the address. */}
      <FilterSelect
        label="Whose leads" param="who" value={params.get("who") ?? "mine"}
        items={[{ value: "mine", label: "My leads" }, { value: "everyone", label: "Everyone's" }, { value: "unassigned", label: "Unassigned" }, ...people.map((p) => ({ value: p.id, label: `${p.name}'s` }))]}
        onChange={(key, value) => update({ [key]: value === "mine" ? "" : value })}
      />
      {select("Place", "place", places)}
      {select("Type", "type", [{ value: "all", label: "All types" }, ...types.map((value) => ({ value, label: pretty(value) }))])}
      {select("Score", "score", scores)}
      {select("AI says", "ai", ais)}
      {select("Source", "source", sources)}
      {FILTER_KEYS.some((key) => key !== "who" && params.has(key)) && (
        <Button variant="ghost" size="sm" onClick={() => { setQuery(""); update(Object.fromEntries(FILTER_KEYS.filter((key) => key !== "who").map((key) => [key, ""]))) }}>
          <XIcon data-icon="inline-start" />
          Clear
        </Button>
      )}
      {found > 0 && (
        <Button variant="secondary" size="sm" nativeButton={false} className="sm:ml-auto" render={<a href={exportHref} download />}>
          <DownloadIcon data-icon="inline-start" />
          Export {found} to Excel
        </Button>
      )}
    </div>
  )
}
