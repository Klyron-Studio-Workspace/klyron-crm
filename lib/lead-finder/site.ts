import { lookup } from "node:dns"
import { get as httpGet, type IncomingMessage } from "node:http"
import { get as httpsGet } from "node:https"
import { BlockList, isIP, type LookupFunction } from "node:net"
import { createBrotliDecompress, createUnzip } from "node:zlib"

import * as cheerio from "cheerio"
import robotsParser from "robots-parser"
import { cleanEmail, ownDomain, publicUrl } from "./contact.ts"

const UA = "KlyronLeadFinder/1.0 (small business research; max 3 pages per site)"
const MAX_BYTES = 2_000_000

export interface SitePage { url: string; title: string; text: string; emails: string[]; links: string[]; facts: string[] }
export type SiteResult = { ok: true; pages: SitePage[] } | { ok: false; why: string }

/** Addresses inside our own server or network. Listed websites are strangers' data, so they must never lead here. */
const privateNetworks = new BlockList()
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) privateNetworks.addSubnet(net, bits, "ipv4")

export function isPrivateAddress(address: string) {
  if (isIP(address) === 4) return privateNetworks.check(address, "ipv4")
  // Only ordinary public IPv6 (2000::/3) is allowed, minus tunnels that can carry a private IPv4 address.
  return !/^[23][0-9a-f]{3}:/i.test(address) || /^(2002:|2001:0{0,4}:)/i.test(address)
}

/** Checks the address actually being connected to, so a public name can't point at a private machine. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 4)
    if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) return callback(new Error("not a public web address"), "", 4)
    if (options.all) return callback(null, addresses)
    callback(null, addresses[0].address, addresses[0].family)
  })
}

/** Follows redirects by hand so each hop is checked. */
async function get(url: string): Promise<{ url: string; status: number; type: string; body: string }> {
  for (let hop = 0; hop < 6; hop++) {
    const safe = publicUrl(url)
    if (!safe) throw new Error("not a public web address")
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const send = safe.startsWith("https:") ? httpsGet : httpGet
      send(safe, { lookup: publicLookup, headers: { "User-Agent": UA, Accept: "text/html,text/plain;q=0.9", "Accept-Encoding": "gzip, deflate, br" }, signal: AbortSignal.timeout(20_000) }, resolve).on("error", reject)
    })
    const status = response.statusCode ?? 0
    if (status >= 300 && status < 400 && response.headers.location) {
      response.destroy()
      url = new URL(response.headers.location, safe).href
      continue
    }
    const encoding = response.headers["content-encoding"]
    const unzip = encoding === "br" ? createBrotliDecompress() : encoding === "gzip" || encoding === "deflate" ? createUnzip() : null
    const stream = unzip ? response.on("error", (e) => unzip.destroy(e)).pipe(unzip) : response
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream) {
      chunks.push(chunk as Buffer)
      if ((size += (chunk as Buffer).length) > MAX_BYTES) break
    }
    response.destroy()
    return { url: safe, status, type: response.headers["content-type"] ?? "", body: Buffer.concat(chunks).toString("utf8") }
  }
  throw new Error("too many redirects")
}

export function readPage(url: string, html: string): SitePage {
  const $ = cheerio.load(html)
  const links = $("a[href]").map((_, a) => $(a).attr("href")!).get()
  const facts = [
    new URL(url).protocol === "https:" ? "Secure connection (HTTPS): yes" : "Secure connection (HTTPS): no",
    $('meta[name="viewport" i]').length ? "Mobile layout tag: yes" : "Mobile layout tag: no",
    $("form textarea").length ? "Enquiry form on this page: yes" : "Enquiry form on this page: no",
  ]
  const title = $("title").first().text().replace(/\s+/g, " ").trim()
  $("script, style, noscript, svg, template").remove()
  $("br, p, div, li, td, h1, h2, h3, h4").append(" ")
  const text = $("body").text().replace(/\s+/g, " ").trim()
  const emails = [...new Set([...links.filter((l) => /^mailto:/i.test(l)), ...(text.match(/[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? [])].map(cleanEmail).filter((e): e is string => !!e))]
  return { url, title, text, emails, links, facts }
}

/** True only when DNS says the domain doesn't exist, so mail to it would bounce. Any lookup trouble counts as "don't know". */
export async function domainGone(domain: string): Promise<boolean> {
  try {
    const r = await fetch(`https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=MX`, { signal: AbortSignal.timeout(15_000) })
    return (await r.json()).Status === 3
  } catch {
    return false
  }
}

/** Reads up to three pages, politely. Stops at robots.txt, blocks, logins and anything that isn't a normal page. */
export async function readSite(start: string): Promise<SiteResult> {
  try {
    const first = publicUrl(start)
    if (!first) return { ok: false, why: "not a public web address" }
    const robotsUrl = new URL("/robots.txt", first).href
    const rb = await get(robotsUrl).catch(() => null)
    const robots = robotsParser(robotsUrl, rb?.status === 200 ? rb.body : "")
    if (robots.isAllowed(first, UA) === false) return { ok: false, why: "robots.txt asks not to be read" }
    const home = await get(first)
    if (home.status !== 200) return { ok: false, why: `answered with error ${home.status}` }
    if (!/html/.test(home.type)) return { ok: false, why: "isn't a web page" }
    const pages = [readPage(home.url, home.body)]
    const more = [...new Set(pages[0].links.filter((l) => /contact|about/i.test(l)).map((l) => { try { return new URL(l, home.url).href.split("#")[0]; } catch { return ""; } }))]
      .filter((l) => l && l !== home.url && ownDomain(l) === ownDomain(home.url) && robots.isAllowed(l, UA) !== false)
      .sort((a, b) => Number(/contact/i.test(b)) - Number(/contact/i.test(a))).slice(0, 2)
    for (const l of more) {
      await new Promise((r) => setTimeout(r, 1000))
      const p = await get(l).catch(() => null)
      if (p?.status === 200 && /html/.test(p.type)) pages.push(readPage(p.url, p.body))
    }
    return { ok: true, pages }
  } catch (e) {
    const { code, message } = e as { code?: string; message: string }
    return { ok: false, why: code === "ENOTFOUND" ? "the domain doesn't exist" : code ?? message }
  }
}
