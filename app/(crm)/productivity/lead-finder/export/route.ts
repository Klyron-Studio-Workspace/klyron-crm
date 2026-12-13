import writeExcelFile, { type Column } from "write-excel-file/node"

import { logEvent, userActor } from "@/lib/audit"
import { requirePermission } from "@/lib/auth/dal"
import { db } from "@/lib/db"
import { dayKey } from "@/lib/format"
import type { Prisma } from "@/lib/generated/prisma/client"
import { AREAS, COUNTRIES, type AreaKey } from "@/lib/lead-finder/areas"
import { listOrder, listWhere, readFilters, statusOf, views } from "@/lib/lead-finder/filters"
import { NEVER } from "@/lib/lead-finder/leads"

type Row = Prisma.ScoutLeadGetPayload<{ include: { contacts: true } }>

const contacts = (lead: Row, kind: "EMAIL" | "PHONE") =>
  lead.rejectReason === NEVER ? "" : lead.contacts.filter((c) => c.kind === kind).map((c) => c.value).join(", ")

const columns: [header: string, width: number, value: (lead: Row) => string | number | Date | null | undefined][] = [
  ["Name", 32, (l) => l.name],
  ["Score", 8, (l) => l.score],
  ["Status", 16, (l) => statusOf(l)],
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
  ["Why rejected", 24, (l) => l.rejectReason],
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

/** The list as it's on screen: same tab, same filters, same order, but without the page's 200-row limit. */
export async function GET(request: Request) {
  const user = await requirePermission("leads", "READ")
  const params = new URL(request.url).searchParams
  const view = params.get("view") ?? "review"
  if (!Object.hasOwn(views, view)) return new Response("Unknown list", { status: 400 })
  const filters = readFilters((key) => params.get(key))
  const leads = await db.scoutLead.findMany({ where: listWhere(view, filters), orderBy: listOrder, include: { contacts: { orderBy: { id: "asc" } } } })
  const file = await writeExcelFile(leads, { columns: sheetColumns, sheet: views[view].label, stickyRowsCount: 1 }).toBuffer()
  await logEvent({ actor: userActor(user), action: "lead_finder.export", metadata: { list: views[view].label, leads: String(leads.length), ...filters } })
  return new Response(new Uint8Array(file), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="klyron-leads-${view}-${dayKey(new Date())}.xlsx"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  })
}
