/**
 * Database test for lead finder searches: two searches claim from the same city at once.
 * Every shop must be claimed by exactly one search, and nothing is created twice.
 * Uses the local database from .env, adds 50 test shops in an unused "test" area and removes them after.
 *
 *   npm run test:claims
 */
import assert from "node:assert/strict"

process.loadEnvFile(".env")

const { db } = await import("@/lib/db")
const { claimShops } = await import("@/lib/lead-finder/jobs")

const AREA = "test_claims"
const PREFIX = "claims-test-"

async function clean() {
  await db.scoutLead.deleteMany({ where: { sourceKey: { startsWith: PREFIX }, area: AREA } })
}

try {
  await clean()
  await db.scoutLead.createMany({
    data: Array.from({ length: 50 }, (_, i) => ({ kind: "SHOP" as const, stage: "FOUND" as const, area: AREA, sourceKey: `${PREFIX}${String(i).padStart(2, "0")}`.padEnd(64, "0"), name: `Claims test shop ${i}`, category: "test", source: "test" })),
  })

  // Two searches, each claiming rounds of 20 until nothing is left, at the same time.
  const takeAll = async (searchId: string) => {
    const got: string[] = []
    for (;;) {
      const shops = await claimShops(searchId, AREA as never)
      if (!shops.length) return got
      got.push(...shops.map((s) => s.id))
      // Mark them checked, as checkShops would, so the next round claims new ones.
      await db.scoutLead.updateMany({ where: { id: { in: shops.map((s) => s.id) } }, data: { stage: "CHECKED", ownerId: null, claimedBy: null } })
    }
  }
  const [a, b] = await Promise.all([takeAll("search-a"), takeAll("search-b")])

  const both = a.filter((id) => b.includes(id))
  assert.equal(both.length, 0, `${both.length} shops were claimed by both searches`)
  assert.equal(new Set([...a, ...b]).size, 50, "every shop is claimed once")
  assert.equal(a.length + b.length, 50, "nothing claimed twice by the same search")
  assert.equal(await db.scoutLead.count({ where: { area: AREA } }), 50, "no duplicates created")
  console.log(`ok: search A took ${a.length}, search B took ${b.length}, none twice`)
} finally {
  await clean()
  await db.$disconnect()
}
