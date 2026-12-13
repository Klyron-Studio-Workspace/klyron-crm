/**
 * One-time move of Lead Scout's data into the CRM's lead finder. Safe to run twice: leads already there are skipped.
 *
 *   node --experimental-transform-types --no-warnings prisma/import-lead-scout.ts <export.json>
 */
import { readFileSync } from "node:fs"

import { PrismaMariaDb } from "@prisma/adapter-mariadb"

import { PrismaClient, type Prisma } from "../lib/generated/prisma/client.ts"

try {
  process.loadEnvFile(".env")
} catch {
  // Use the real environment.
}

type Row = Omit<Prisma.ScoutLeadCreateInput, "evidence"> & { evidence: { page: number; quote: string }[] | null; pageList: Prisma.ScoutPageCreateWithoutLeadInput[] }
const data = JSON.parse(readFileSync(process.argv[2], "utf8")) as { leads: Row[]; blocks: Prisma.ScoutBlockCreateManyInput[] }
const db = new PrismaClient({ adapter: new PrismaMariaDb(process.env.DATABASE_URL!) })
let added = 0
for (const { evidence, pageList, ...lead } of data.leads) {
  if (await db.scoutLead.count({ where: { sourceKey: lead.sourceKey } })) continue
  await db.$transaction(async (tx) => {
    const { id } = await tx.scoutLead.create({ data: lead })
    // Evidence points at pages by number, so it needs their new IDs. A post's own text stays page 0.
    const ids: number[] = []
    for (const page of pageList) ids.push((await tx.scoutPage.create({ data: { ...page, leadId: id } as Prisma.ScoutPageUncheckedCreateInput })).id)
    if (evidence) await tx.scoutLead.update({ where: { id }, data: { evidence: evidence.map((e) => ({ page_id: lead.kind === "POST" ? 0 : ids[e.page], quote: e.quote })) } })
  })
  added++
}
await db.scoutBlock.createMany({ data: data.blocks, skipDuplicates: true })
console.log(`Added ${added} leads, ${data.leads.length - added} were already there.`)
await db.$disconnect()
