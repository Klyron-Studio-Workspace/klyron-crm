"use client"

import * as React from "react"
import Link from "next/link"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { ArrowDownIcon, ArrowUpIcon, DownloadIcon, SparklesIcon, Trash2Icon, XIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { FormState } from "@/lib/actions/state"
import { useToast } from "@/components/ui/toast"
import { bulkAction } from "@/lib/actions/lead-finder"
import { cn } from "@/lib/utils"

export type TableRowData = {
  id: string
  name: string
  type: string
  place: string
  email: string | null
  phone: string | null
  score: number | null
  mine: boolean
  ai: "contact" | "unsure" | "skip" | null
  status: string
  found: string
  /** "You", a colleague's name, or "Unassigned". */
  owner: string
}

type Props = {
  rows: TableRowData[]
  showStatus: boolean
  /** Shown when the list holds more than the person's own leads. */
  showOwner: boolean
  canWrite: boolean
  aiOn: boolean
  moveTo: { value: string; label: string }[]
  exportHref: string
  page: number
  pages: number
  total: number
}

const aiBadge = { contact: "success", unsure: "warning", skip: "neutral" } as const

export function LeadTable({ rows, showStatus, showOwner, canWrite, aiOn, moveTo, exportHref, page, pages, total }: Props) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const toast = useToast()
  const [to, setTo] = React.useState<string | null>(null)
  const [state, action, pending] = React.useActionState<FormState | undefined, FormData>(async (prev, data) => {
    const answer = await bulkAction(prev, data)
    if (answer?.error) toast.add({ type: "error", title: "Nothing changed for some leads", description: answer.error })
    else if (answer?.message) toast.add({ type: "success", title: answer.message })
    return answer
  }, undefined)
  const open = params.get("lead")

  // The ticks only cover what's on screen, so a new page or tab starts with none.
  const ids = rows.map((r) => r.id).join(",")
  const [ticks, setTicks] = React.useState({ on: ids, set: new Set<string>() })
  const picked = ticks.on === ids ? ticks.set : new Set<string>()
  const setPicked = (next: Set<string> | ((prev: Set<string>) => Set<string>)) =>
    setTicks((t) => ({ on: ids, set: typeof next === "function" ? next(t.on === ids ? t.set : new Set()) : next }))
  // A finished bulk action clears the ticks once.
  const [answered, setAnswered] = React.useState(state)
  if (state !== answered) {
    setAnswered(state)
    if (state?.ok) setPicked(new Set())
  }

  const href = (next: Record<string, string | null>) => {
    const search = new URLSearchParams(params.toString())
    for (const [key, value] of Object.entries(next)) if (value === null) search.delete(key); else search.set(key, value)
    return `${pathname}?${search}`
  }
  const sortKey = params.get("sort") ?? "score"
  const sortDir = params.get("dir") ?? (sortKey === "name" ? "asc" : "desc")
  const sortLink = (key: string, label: string, className?: string) => {
    const active = sortKey === key
    const dir = active ? (sortDir === "asc" ? "desc" : "asc") : key === "name" ? "asc" : "desc"
    const Icon = sortDir === "asc" ? ArrowUpIcon : ArrowDownIcon
    return (
      <TableHead className={className} aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : undefined}>
        <Link href={href({ sort: key, dir, page: null })} scroll={false} className="inline-flex items-center gap-1 hover:text-foreground">
          {label}{active && <Icon aria-hidden className="size-3.5" />}
        </Link>
      </TableHead>
    )
  }

  const all = rows.length > 0 && rows.every((r) => picked.has(r.id))
  const some = picked.size > 0 && !all
  const toggle = (id: string, on: boolean) => setPicked((prev) => { const next = new Set(prev); if (on) next.add(id); else next.delete(id); return next })
  const chosen = [...picked].join(",")

  return (
    <div className="flex flex-col gap-3">
      {canWrite && picked.size > 0 && (
        <form action={action} className="sticky top-16 z-20 flex flex-wrap items-center gap-2 rounded-xl bg-foreground px-3 py-2 text-background shadow-lg" aria-label="Actions for the ticked leads">
          <input type="hidden" name="ids" value={chosen} />
          <p className="mr-1 text-sm font-medium tabular-nums">{picked.size} ticked</p>
          <Select name="to" items={moveTo} value={to} onValueChange={(value: string | null) => setTo(value)}>
            <SelectTrigger aria-label="Move the ticked leads to" className="h-8! min-w-36 bg-background text-foreground"><SelectValue placeholder="Move to…" /></SelectTrigger>
            <SelectContent>{moveTo.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
          </Select>
          <Button type="submit" size="sm" variant="secondary" name="do" value="move" disabled={pending || !to}>Move</Button>
          {aiOn && <Button type="submit" size="sm" variant="secondary" name="do" value="judge" disabled={pending}><SparklesIcon data-icon="inline-start" />{pending ? "Working…" : "Judge with AI"}</Button>}
          <Button size="sm" variant="secondary" nativeButton={false} render={<a href={`${exportHref}&ids=${chosen}`} download />}><DownloadIcon data-icon="inline-start" />Export</Button>
          <Button
            type="submit" size="sm" variant="secondary" name="do" value="delete" disabled={pending}
            onClick={(e) => { if (!confirm(`Delete ${picked.size} lead${picked.size === 1 ? "" : "s"}? A later search may find them again. To keep them away for good, use Never contact instead.`)) e.preventDefault() }}
          >
            <Trash2Icon data-icon="inline-start" />Delete
          </Button>
          <Button type="button" size="sm" variant="ghost" className="ml-auto text-background hover:bg-background/10 hover:text-background" onClick={() => setPicked(new Set())}>
            <XIcon data-icon="inline-start" />Clear
          </Button>
        </form>
      )}

      <Table density="compact">
        <TableHeader>
          <TableRow>
            {canWrite && (
              <TableHead className="w-10">
                <Checkbox aria-label="Tick every lead on this page" checked={all} indeterminate={some} onCheckedChange={(on) => setPicked(on ? new Set(rows.map((r) => r.id)) : new Set())} />
              </TableHead>
            )}
            {sortLink("name", "Name")}
            <TableHead className="hidden md:table-cell">Place</TableHead>
            <TableHead className="hidden sm:table-cell">Phone</TableHead>
            <TableHead className="hidden lg:table-cell">Email</TableHead>
            {sortLink("score", "Score", "text-right")}
            <TableHead className="hidden sm:table-cell">AI says</TableHead>
            {showStatus && <TableHead className="hidden sm:table-cell">Status</TableHead>}
            {showOwner && <TableHead className="hidden sm:table-cell">Owner</TableHead>}
            {sortLink("found", "Found", "hidden md:table-cell")}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow
              key={r.id} aria-selected={r.id === open}
              className={cn("cursor-pointer", r.id === open && "bg-primary-tint hover:bg-primary-tint")}
              onClick={(e) => { if (!(e.target as HTMLElement).closest("a,button,[role=checkbox],input")) router.push(href({ lead: r.id }), { scroll: false }) }}
            >
              {canWrite && (
                <TableCell>
                  <Checkbox aria-label={`Tick ${r.name}`} checked={picked.has(r.id)} onCheckedChange={(on) => toggle(r.id, on)} />
                </TableCell>
              )}
              <TableCell className="max-w-72">
                <Link href={href({ lead: r.id })} scroll={false} className="block truncate font-medium hover:underline">{r.name}</Link>
                <span className="block truncate text-xs text-muted-foreground">{r.type}<span className="md:hidden">{r.place && `, ${r.place}`}</span>{showStatus && <span className="sm:hidden"> · {r.status}</span>}{showOwner && <span className="sm:hidden"> · {r.owner}</span>}</span>
                {r.phone && <a href={`tel:${r.phone.replace(/[^\d+]/g, "")}`} className="block text-xs tabular-nums sm:hidden">{r.phone}</a>}
              </TableCell>
              <TableCell className="hidden max-w-40 truncate text-muted-foreground md:table-cell">{r.place}</TableCell>
              <TableCell className="hidden whitespace-nowrap tabular-nums sm:table-cell">{r.phone ? <a href={`tel:${r.phone.replace(/[^\d+]/g, "")}`} className="hover:underline">{r.phone}</a> : <span className="text-muted-foreground">none</span>}</TableCell>
              <TableCell className="hidden max-w-56 truncate lg:table-cell">{r.email ?? <span className="text-muted-foreground">none</span>}</TableCell>
              <TableCell className="text-right">
                {r.score === null ? <span className="text-muted-foreground">–</span> : <span className="font-semibold">{r.score}</span>}
                {r.mine && <span className="block text-[11px] text-muted-foreground">set by you</span>}
              </TableCell>
              <TableCell className="hidden sm:table-cell">
                {r.ai ? <Badge variant={aiBadge[r.ai]}>{r.ai}</Badge> : <span className="text-xs text-muted-foreground">not judged</span>}
              </TableCell>
              {showStatus && <TableCell className="hidden text-muted-foreground sm:table-cell">{r.status}</TableCell>}
              {showOwner && <TableCell className={cn("hidden max-w-32 truncate sm:table-cell", r.owner !== "You" && "text-muted-foreground")}>{r.owner}</TableCell>}
              <TableCell className="hidden whitespace-nowrap text-muted-foreground md:table-cell">{r.found}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      {pages > 1 && (
        <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="text-muted-foreground tabular-nums">Page {page} of {pages}, {total} leads</p>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" disabled={page <= 1} nativeButton={false} render={page > 1 ? <Link href={href({ page: String(page - 1), lead: null })} /> : <span />}>Previous</Button>
            <Button variant="secondary" size="sm" disabled={page >= pages} nativeButton={false} render={page < pages ? <Link href={href({ page: String(page + 1), lead: null })} /> : <span />}>Next</Button>
          </div>
        </nav>
      )}
    </div>
  )
}
