// One-off, safe to re-run: removes the old shared WhatsApp login and media after the whatsapp_accounts migration.
//  1. Old login files directly inside WHATSAPP_AUTH_DIR (per-account logins live in subfolders and are never touched).
//  2. Files of stored_file rows with whatsapp = 1 and no waAccountId (pre-migration media), then those rows.
// Run after `npm run db:deploy`: node scripts/whatsapp-reset.mjs
import { readdirSync, rmSync } from "node:fs"
import path from "node:path"

import mariadb from "mariadb"

for (const f of [".env", ".env.local"]) {
  try { process.loadEnvFile(f) } catch { /* missing file is fine */ }
}

const ROOT = path.resolve(import.meta.dirname, "..")
const AUTH_DIR = path.resolve(ROOT, process.env.WHATSAPP_AUTH_DIR || "storage/whatsapp-auth")
const UPLOAD_DIR = path.resolve(ROOT, process.env.UPLOAD_DIR || "storage/uploads")
const OLD_LOGIN = /^(creds\.json|(app-state|pre-key|session|sender-key|lid-mapping|device-list|tctoken)-.+)$/

let files = 0

// 1. Old login files: direct children that are files only.
try {
  for (const e of readdirSync(AUTH_DIR, { withFileTypes: true })) {
    if (e.isFile() && OLD_LOGIN.test(e.name)) {
      rmSync(path.join(AUTH_DIR, e.name), { force: true })
      files++
    }
  }
} catch (err) {
  if (err.code !== "ENOENT") throw err
}

// 2. Old WhatsApp media: files first, rows after, so a crash in between just means a re-run.
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set")
const url = new URL(process.env.DATABASE_URL)
const conn = await mariadb.createConnection({
  host: url.hostname,
  port: Number(url.port) || 3306,
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
  database: decodeURIComponent(url.pathname.slice(1)),
})
try {
  const rows = await conn.query("SELECT storageKey FROM stored_file WHERE whatsapp = 1 AND waAccountId IS NULL")
  for (const { storageKey } of rows) {
    const full = path.resolve(UPLOAD_DIR, storageKey)
    if (!full.startsWith(UPLOAD_DIR + path.sep)) continue // same guard as lib/files/storage.ts pathFor
    rmSync(full, { force: true })
    rmSync(`${full}.thumb.webp`, { force: true })
    files++
  }
  const res = await conn.query("DELETE FROM stored_file WHERE whatsapp = 1 AND waAccountId IS NULL")
  console.log(`[whatsapp-reset] removed ${files} files and ${res.affectedRows} stored_file rows`)
} finally {
  await conn.end()
}
