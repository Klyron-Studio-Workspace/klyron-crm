import { getDomain, parse } from "tldts"

export const FREEMAIL = new Set(["gmail.com", "hotmail.com", "yahoo.com", "outlook.com", "live.com", "icloud.com", "ymail.com", "msn.com", "aol.com", "googlemail.com", "proton.me", "protonmail.com", "hotmail.co.uk", "yahoo.co.uk", "yahoo.com.pk",
  "live.co.uk", "outlook.co.uk", "aol.co.uk", "googlemail.co.uk", "btinternet.com", "btconnect.com", "sky.com", "virginmedia.com", "virgin.net", "ntlworld.com", "blueyonder.co.uk", "talktalk.net", "tiscali.co.uk", "plus.com", "me.com", "mac.com", "mail.com", "gmx.com", "gmx.co.uk", "zoho.com",
  "comcast.net", "att.net", "sbcglobal.net", "verizon.net", "bellsouth.net", "cox.net", "charter.net", "optonline.net", "earthlink.net", "rocketmail.com"])
const TYPO_DOMAINS = new Set(["gamil.com", "gmial.com", "gmai.com", "gmail.con", "gmail.co", "hotmai.com", "hotmial.com", "yaho.com"])

/** Sites where many businesses share one domain, so it never identifies a business. */
const SHARED = new Set(["facebook.com", "fb.com", "instagram.com", "twitter.com", "x.com", "linkedin.com", "youtube.com", "tiktok.com", "pinterest.com", "whatsapp.com", "wa.me", "linktr.ee", "google.com", "goo.gl", "daraz.pk", "olx.com.pk", "reddit.com", "yelp.com", "yell.com", "foursquare.com", "tripadvisor.com", "wikipedia.org", "business.site", "wixsite.com", "wix.com", "medium.com", "amazon.com", "etsy.com", "alibaba.com", "waze.com", "foodpanda.pk"])

export function cleanEmail(raw: string): string | null {
  const e = raw.trim().toLowerCase().replace(/^mailto:/, "").split("?")[0]
  if (!/^[a-z0-9][a-z0-9._%+-]*@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$/.test(e) || e.includes("..") || e.length > 254) return null
  const host = e.split("@")[1]
  if (TYPO_DOMAINS.has(host) || /\.(png|jpe?g|gif|webp|svg|css|js)$/.test(host) || /(^|\.)(example|sentry|wixpress)\./.test(host)) return null
  return e
}

/** E.164 for Pakistani, UK and US numbers; numbers already starting with + are kept as digits. */
export function cleanPhone(raw: string, country: string): string | null {
  const plus = raw.trim().startsWith("+")
  let d = raw.replace(/\D/g, "")
  if (!plus && d.startsWith("00")) d = d.slice(2)
  else if (!plus && country === "PK" && d.startsWith("0")) d = "92" + d.slice(1)
  else if (!plus && country === "GB" && d.startsWith("0")) d = "44" + d.slice(1)
  else if (!plus && country === "US" && d.length === 10) d = "1" + d
  return d.length >= 8 && d.length <= 15 ? "+" + d : null
}

/** The business's own registrable domain, or null for shared hosts, IPs and nonsense. smith.co.uk stays smith.co.uk. */
export function ownDomain(urlOrHost: string): string | null {
  const d = getDomain(urlOrHost, { allowPrivateDomains: true })
  const open = getDomain(urlOrHost)
  if (!d || !open || SHARED.has(d) || SHARED.has(open)) return null
  return d
}

export function emailDomain(email: string): string | null {
  const host = email.split("@")[1]
  return FREEMAIL.has(host) ? null : ownDomain(host)
}

/** Only public web addresses: no IPs, localhost or odd ports, so listed data can't point us at this PC's network. */
export function publicUrl(raw: string): string | null {
  try {
    const u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : "http://" + raw)
    const p = parse(u.hostname)
    if (!/^https?:$/.test(u.protocol) || u.port || u.username || p.isIp || !p.domain || !p.isIcann) return null
    return u.href
  } catch {
    return null
  }
}

const GENERIC = new Set("the and of for new shop store stores online pakistan karachi london usa inc llc plc official furniture furnitures jewellers jewellery jeweller jewelers jewelry electronics electronic electric clothing clothes cloth fashion garments garment collection collections house center centre traders trader enterprises enterprise company pvt ltd limited interior interiors boutique shoes shoe gift gifts brand men mens women womens kids wear fabrics fabric gold silver".split(" "))

export const nameTokens = (name: string) =>
  name.toLowerCase().normalize("NFKD").split(/[^a-z0-9]+/).filter((t) => t.length > 2 && !GENERIC.has(t))

/** Does a site really belong to this business? It's the domain of the shop's email, or shows its phone, email or full name. */
export function ownsSite(b: { name: string; phones: string[]; emails: string[] }, site: { url: string; title: string; text: string }): boolean {
  const digits = site.text.replace(/[^\d]/g, "")
  if (b.phones.some((p) => p.length >= 10 && digits.includes(p.replace(/\D/g, "").slice(-9)))) return true
  const text = site.text.toLowerCase()
  if (b.emails.some((e) => text.includes(e))) return true
  const domain = ownDomain(site.url)
  if (domain && b.emails.some((e) => emailDomain(e) === domain)) return true
  // "New Threads" must not match "Sharp Threads", and "New Gift Store" names nobody in particular.
  const plain = (s: string) => " " + s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join(" ") + " "
  return nameTokens(b.name).join("").length >= 4 && plain(site.title).includes(plain(b.name))
}
