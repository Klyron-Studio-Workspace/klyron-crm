import { createWriteStream } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable, Transform } from "node:stream"
import { pipeline } from "node:stream/promises"
import { createInflateRaw } from "node:zlib"

const REGISTER = "https://download.companieshouse.gov.uk/"
const TYPES = ["Private Limited Company", "Public Limited Company", "Limited Liability Partnership"]

/** "Smith & Sons (London) Ltd." and "SMITH AND SONS (LONDON) LIMITED" are one name. The same steps run in SQL on the register's side. */
const KEY = (column: string) =>
  `trim(regexp_replace(regexp_replace(regexp_replace(replace(upper(${column}), '&', ' AND '), '[''’.]', '', 'g'), '[^A-Z0-9]+', ' ', 'g'), ' (LTD|LIMITED|LLP|PLC) *$', ''))`

/** The register's files are zips holding one CSV each, so skipping the zip header leaves a plain deflate stream. */
export function skipZipHeader() {
  let held: Buffer | null = Buffer.alloc(0)
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      if (!held) return done(null, chunk)
      held = Buffer.concat([held, chunk])
      if (held.length < 30) return done()
      if (held.readUInt32LE(0) !== 0x04034b50 || held.readUInt16LE(8) !== 8) return done(new Error("The UK company register sent a file we can't read"))
      const start = 30 + held.readUInt16LE(26) + held.readUInt16LE(28)
      if (held.length < start) return done()
      const rest = held.subarray(start)
      held = null
      done(null, rest)
    },
  })
}

/**
 * UK rules let us email companies, but not sole traders or ordinary partnerships without their consent. This keeps only the shops
 * that are surely an active company on the Companies House register: the same name, and either the same postcode or "Ltd" in the shop's own name.
 * Uses the register's free monthly download (about 470 MB), one part at a time. Returns shop ID → company number.
 */
export async function matchCompanies(shops: { id: string; name: string; postcode: string }[], signal?: AbortSignal): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  if (!shops.length) return found
  const page = await fetch(`${REGISTER}en_output.html`, { signal })
  const parts = [...new Set((await page.text()).match(/BasicCompanyData-\d{4}-\d{2}-\d{2}-part\d+_\d+\.zip/g))]
  if (!page.ok || !parts.length) throw new Error("The UK company register's download page has changed or isn't answering")

  const { DuckDBInstance } = await import("@duckdb/node-api")
  const folder = await mkdtemp(join(tmpdir(), "companies-"))
  const instance = await DuckDBInstance.create(":memory:", { memory_limit: "512MB", threads: "2" })
  const db = await instance.connect()
  const stop = () => db.interrupt()
  signal?.addEventListener("abort", stop)
  try {
    await db.run("CREATE TABLE shop AS SELECT * FROM (SELECT unnest(from_json($shops, '[{\"id\":\"VARCHAR\",\"name\":\"VARCHAR\",\"postcode\":\"VARCHAR\"}]'), recursive := true))", { shops: JSON.stringify(shops) })
    const csv = join(folder, "part.csv")
    for (const part of parts) {
      const response = await fetch(REGISTER + part, { signal })
      if (!response.ok || !response.body) throw new Error(`The UK company register answered with error ${response.status}`)
      await pipeline(Readable.fromWeb(response.body as never), skipZipHeader(), createInflateRaw(), createWriteStream(csv), { signal })
      const rows = await db.runAndReadAll(`
        WITH company AS (
          SELECT trim("CompanyName") AS name, trim("CompanyNumber") AS number, replace(upper("RegAddress.PostCode"), ' ', '') AS postcode
          FROM read_csv('${csv.replaceAll("\\", "/").replaceAll("'", "''")}', header = true, all_varchar = true, quote = '"', escape = '"', delim = ',', null_padding = true, strict_mode = false, parallel = false)
          WHERE trim("CompanyStatus") = 'Active' AND trim("CompanyCategory") IN (${TYPES.map((t) => `'${t}'`).join(", ")}))
        SELECT shop.id, company.number FROM shop JOIN company ON ${KEY("shop.name")} = ${KEY("company.name")}
        WHERE ${KEY("shop.name")} <> '' AND (replace(upper(shop.postcode), ' ', '') = company.postcode OR regexp_matches(trim(shop.name), '(?i)\\b(ltd|limited|llp|plc)\\.?$'))`)
      for (const row of rows.getRowObjects()) found.set(String(row.id), String(row.number))
    }
    return found
  } finally {
    signal?.removeEventListener("abort", stop)
    db.closeSync()
    instance.closeSync()
    await rm(folder, { recursive: true, force: true })
  }
}
