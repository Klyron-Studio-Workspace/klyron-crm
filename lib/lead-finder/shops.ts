import "server-only"

import { AREAS, type AreaKey } from "@/lib/lead-finder/areas"
import { matchCompanies } from "@/lib/lead-finder/companies"
import { FREEMAIL, ownDomain, publicUrl } from "@/lib/lead-finder/contact"
import type { FoundShop } from "@/lib/lead-finder/leads"

const CATEGORIES = "clothing|fashion|jewel|furniture|electronics|cosmetics|beauty_supply|shoe|boutique|gift|home_goods"

const STAC = "https://stac.overturemaps.org"
const getJson = async (url: string, signal?: AbortSignal) => {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`Open map data answered with error ${response.status}`)
  return response.json()
}

/**
 * Independent shops in one city with an email, from the latest Overture Maps release. Takes a few minutes.
 * Only shops with no website listed, except in the UK: too few companies there lack one, so their sites are checked for problems instead.
 */
export async function pullShops(area: AreaKey, signal?: AbortSignal): Promise<{ release: string; shops: FoundShop[] }> {
  const { latest: release } = (await getJson(`${STAC}/catalog.json`, signal)) as { latest: string }
  if (!/^[\d.-]+$/.test(release)) throw new Error("Open map data has an unexpected release name")
  const base = `${STAC}/${release}/places/place/`
  const collection = (await getJson(`${base}collection.json`, signal)) as { links: { rel: string; href: string }[]; extent: { spatial: { bbox: number[][] } } }
  const items = collection.links.filter((l) => l.rel === "item")
  const { west, south, east, north, country } = AREAS[area]
  const files: string[] = []
  // The first box covers the whole world; the rest match the files in order.
  for (const [i, [w, s, e, n]] of collection.extent.spatial.bbox.slice(1).entries()) {
    if (!(w <= east && e >= west && s <= north && n >= south)) continue
    const item = await getJson(new URL(items[i].href, base).href, signal)
    const href: string = item.assets.aws.href
    const path = href.slice(href.indexOf("release/"))
    if (!/^release\/[\w./=-]+$/.test(path)) throw new Error("Open map data has an unexpected file name")
    files.push(`'https://overturemapswestus2.blob.core.windows.net/${path}'`)
  }

  const { DuckDBInstance } = await import("@duckdb/node-api")
  const instance = await DuckDBInstance.create(":memory:", { memory_limit: "512MB", threads: "2" })
  const db = await instance.connect()
  const stop = () => db.interrupt()
  signal?.addEventListener("abort", stop)
  try {
    await db.run("INSTALL httpfs; LOAD httpfs; SET http_timeout=300; SET http_retries=10")
    const reader = await db.runAndReadAll(`
      SELECT id, names.primary AS name, taxonomy.primary AS category, concat_ws(', ', addresses[1].freeform, addresses[1].locality) AS address, coalesce(addresses[1].postcode, '') AS postcode,
        confidence, to_json(coalesce(websites, []))::VARCHAR AS websites, to_json(emails)::VARCHAR AS emails, to_json(coalesce(phones, []))::VARCHAR AS phones, to_json(coalesce(socials, []))::VARCHAR AS socials
      FROM read_parquet([${files.join(", ")}])
      WHERE bbox.xmin BETWEEN ${west} AND ${east} AND bbox.ymin BETWEEN ${south} AND ${north}
        AND coalesce(operating_status, 'open') = 'open' AND confidence >= 0.5 AND brand.names.primary IS NULL AND names.primary IS NOT NULL
        AND addresses[1].country = '${country}' AND regexp_matches(taxonomy.primary, '${CATEGORIES}')
        AND len(emails) > 0 ${country === "GB" ? "" : "AND coalesce(len(websites), 0) = 0"}
      ORDER BY confidence DESC`)
    const list = (value: unknown) => JSON.parse(String(value)) as string[]
    const shops = reader.getRowObjects().map((r) => ({
      id: String(r.id), name: String(r.name), category: String(r.category), address: [r.address, r.postcode].filter(Boolean).join(", "), postcode: String(r.postcode), area, country, confidence: Number(r.confidence),
      website: list(r.websites).find((w) => ownDomain(w) && publicUrl(w)), emails: list(r.emails), phones: list(r.phones), socials: list(r.socials),
    }))
    if (country !== "GB") return { release, shops }
    // Nothing is kept about UK shops we may not email.
    const own = shops.filter((s) => s.emails.some((e) => !FREEMAIL.has(e.toLowerCase().split("@")[1])))
    const companies = await matchCompanies(own, signal)
    return { release, shops: own.flatMap((s) => (companies.has(s.id) ? [{ ...s, company: companies.get(s.id) }] : [])) }
  } finally {
    signal?.removeEventListener("abort", stop)
    db.closeSync()
    instance.closeSync()
  }
}
