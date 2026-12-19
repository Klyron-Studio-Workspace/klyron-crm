// Runs a server-side TypeScript script outside Next.js: "@/..." points at the project, and the
// "server-only" marker (which Next.js provides) is replaced with nothing.
//   node scripts/run-server-ts.mjs scripts/test-search-claims.ts
import { fileURLToPath, pathToFileURL } from "node:url"
import path from "node:path"
import { createJiti } from "jiti"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const jiti = createJiti(import.meta.url, {
  alias: { "@/": `${root.replaceAll("\\", "/")}/`, "server-only": fileURLToPath(new URL("./server-only-stub.mjs", import.meta.url)) },
})
await jiti.import(pathToFileURL(path.resolve(process.argv[2])).href)
