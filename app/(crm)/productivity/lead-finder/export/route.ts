import writeExcelFile, { type Column } from "write-excel-file/node"

import { logEvent, userActor } from "@/lib/audit"
import { requirePermission } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { dayKey } from "@/lib/format"
import type { Prisma } from "@/lib/generated/prisma/client"
import { AREAS, COUNTRIES, type AreaKey } from "@/lib/lead-finder/areas"
import { isTab, listWhere, orderOf, readFilters, readSort } from "@/lib/lead-finder/filters"
import { STATUSES, statusOf } from "@/lib/lead-finder/status"

type Row = Prisma.ScoutLeadGetPayload<{ include: { contacts: true } }>

const contacts = (lead: Row, kind: "EMAIL" | "PHONE") =>
  lead.stage === "NEVER" ? "" : lead.contacts.filter((c) => c.kind === kind).map((c) => c.value).join(", ")

const columns: [header: string, width: number, value: (lead: Row) => string | number | Date | null | undefined][] = [
  ["Name", 32, (l) => l.name],
  ["Score", 8, (l) => l.shownScore],
  ["Status", 16, (l) => { const s = statusOf(l); return s === "expired" ? "Expired" : STATUSES[s].label }],
  ["AI says", 10, (l) => l.verdict?.toLowerCase()],
  ["Type", 22, (l) => l.category.replaceAll("_", " ")],
  ["City", 14, (l) => (l.area ? AREAS[l.area as AreaKey]?.label : null)],
  ["Country", 16, (l) => COUNTRIES[l.country ?? ""]],
  ["Address", 40, (l) => l.address],
  ["Email", 34, (l) => contacts(l, "EMAIL")],
  ["Phone", 20, (l) => contacts(l, "PHONE")],
  ["Website", 30, (l) => l.website],
  ["Social page or post", 36, (l) => l.url],
  ["UK company number", 20, (l) => l.company],
  ["What they need", 60, (l) => l.problem],
  ["Service", 30, (l) => l.service],
  ["Subject", 36, (l) => l.subject],
  ["Message", 70, (l) => l.body],
  ["Your reason for the score", 40, (l) => l.myReason],
  ["Why not a fit", 24, (l) => l.rejectReason],
  ["Notes", 50, (l) => l.notes],
  ["Found on", 13, (l) => l.foundAt],
  ["Emailed on", 13, (l) => l.sentAt],
  ["Emailed to", 34, (l) => l.sentTo],
  ["Source", 28, (l) => l.source],
]
const sheetColumns: Column<Row>[] = columns.map(([header, width, value]) => ({
  width, header: { value: header, fontWeight: "bold" },
  cell: (lead) => {
    const v = value(lead)
    if (v instanceof Date) return { value: v, type: Date, format: "dd mmm yyyy", alignVertical: "top" }
    if (typeof v === "number") return { value: v, type: Number, alignVertical: "top" }
    return v ? { value: v, type: String, alignVertical: "top" } : null
  },
}))

/** The list as it's on screen: same tab, filters and order, without paging. `ids` narrows it to the ticked rows. */
export async function GET(request: Request) {
  const user = await requirePermission("leads", "READ")
  const params = new URL(request.url).searchParams
  const tab = params.get("tab") ?? "all"
  if (!isTab(tab)) return new Response("Unknown list", { status: 400 })
  const filters = readFilters((key) => params.get(key))
  const ids = (params.get("ids") ?? "").split(",").filter(Boolean).slice(0, 500)
  const where = ids.length ? { AND: [listWhere(tab, filters, user.id), { id: { in: ids } }] } : listWhere(tab, filters, user.id)
  const leads = await db.scoutLead.findMany({ where, orderBy: orderOf(readSort(params.get("sort"), params.get("dir"))), include: { contacts: { orderBy: { id: "asc" } } } })
  const label = tab === "all" ? "All leads" : STATUSES[tab].label
  const file = await writeExcelFile(leads, { columns: sheetColumns, sheet: label, stickyRowsCount: 1 }).toBuffer()
  await logEvent({ actor: userActor(user), action: "lead_finder.export", metadata: { list: label, leads: String(leads.length), ...filters } })
  return new Response(new Uint8Array(file), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="klyron-leads-${tab}-${dayKey(new Date())}.xlsx"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  })
}
