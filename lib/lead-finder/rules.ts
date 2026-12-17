import { FREEMAIL } from "./contact.ts"
import { WORK } from "./prompt.ts"

/** Leads scoring below this go to Not a fit even when the AI would contact them. */
export { GOOD_SCORE } from "./status.ts"

export type Evidence = { page_id: number; quote: string }

const norm = (s: string) => s.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, " ").trim()

/** Every quote must really be in the saved page it names. Returns the problems found. */
export function checkEvidence(evidence: Evidence[], pages: Map<number, string>): string[] {
  if (!evidence.length) return ["At least one evidence quote is required."]
  return evidence.flatMap((e) => {
    const text = pages.get(e.page_id)
    if (text === undefined) return [`Page ${e.page_id} isn't one of this lead's pages.`]
    const q = norm(e.quote)
    if (q.length < 8) return [`Quote is too short to check: "${e.quote}"`]
    return norm(text).includes(q) ? [] : [`This quote isn't on page ${e.page_id}: "${e.quote}"`]
  })
}

/** 0 to 20. A shop's own-domain or role address is the best route; a free mailbox is fine but weaker. */
export function reachableBusiness(emails: string[]): number {
  if (!emails.length) return 0
  return emails.some((e) => !FREEMAIL.has(e.split("@")[1]) || /^(info|sales|contact|hello|admin|support|orders?)@/.test(e)) ? 20 : 14
}

export const ageDays = (date: Date | null, at = Date.now()) => (date ? Math.floor((at - date.getTime()) / 864e5) : null)

export function reachablePost(postedAt: Date | null, at = Date.now()): number {
  const d = ageDays(postedAt, at)
  if (d === null) return 8
  return d <= 3 ? 20 : d <= 14 ? 12 : d <= 30 ? 5 : 0
}

/** Claude picks levels from 0 to 4; code turns them into points: need 40, fit 25, proof 15, reachable 20. */
export const score = (l: { need: number; fit: number; proof: number }, reachable: number) =>
  Math.round((l.need / 4) * 40 + (l.fit / 4) * 25 + (l.proof / 4) * 15 + reachable)

/** Drafts may not contain links to other sites, prices or results we can't back up. */
export function checkDraft(subject: string, body: string): string[] {
  const t = subject + "\n" + body, out: string[] = []
  const links = t.match(/\b(?:https?:\/\/|www\.)[^\s)]+/gi) ?? []
  if (links.some((l) => !/^(https?:\/\/)?(www\.)?klyronstudio\.com(\/.*|[.,!?]*)$/i.test(l))) out.push("Only links to www.klyronstudio.com are allowed.")
  if (/(?:\bpkr|\brs\.?|\$|£|€)\s?\d|\d+\s?%/i.test(t)) out.push("Don't include prices or percentages.")
  if (/\b(guarantee|guaranteed|no\. ?1|number one|best in)\b/i.test(t)) out.push("Don't include guarantees or 'best' claims.")
  if (/\bteam (of|is) (just |only )?(\d+|two|three|four|five|six)\b|\b(\d+|two|three|four|five|six)[- ](people|person|developer|man)\b/i.test(t)) out.push("Don't say how many people work at Klyron.")
  if (subject.length > 80) out.push("Subject must be 80 characters or fewer.")
  if (body.length > 900) out.push(`Body must be 900 characters or fewer (it has ${body.length}).`)
  if (body.trim().length < 80) out.push("Body is too short.")
  if (/\[[^\]]+\]|\{\{/.test(t)) out.push("Remove placeholders.")
  return out
}

const PAST_WORK = /\b(digitalix|wetechon|mepfsuite|equinova|rayniva)\b|\b(we|we've|we have|i|i've|klyron)\b[^.?!\n]{0,30}\b(built|rebuilt|made|created|designed|redesigned|developed|delivered|launched|helped|worked)\b|\b(our|past|previous|recent|other) (clients?|customers?|projects?)\b/i

const NO_WEBSITE = /\b(does not|doesn't|do not|don't)\b[^.?!\n]{0,15}\bhave (a|any|your own)\b[^.?!\n]{0,20}\b(web)?site|\b(has|have|is|are) (no|without a) ([a-z]+ )?(web)?site/i

/** AI drafts only: claims it tends to invent or overstate. A person may still use their own words. */
export function checkAiClaims(body: string): string[] {
  const text = body.replaceAll("’", "'")
  const rest = WORK.reduce((left, sentence) => left.replace(sentence, ""), text)
  return [
    ...(PAST_WORK.test(rest) ? ["Claims about past work must be one sentence copied word for word from the past work list, or left out."] : []),
    ...(NO_WEBSITE.test(text) ? [`Our search can miss a website, so write "I couldn't find a website for your shop", not that they don't have one.`] : []),
  ]
}

/** AI drafts for shops: what cold emails from the smaller model tend to leave out, and payments that only exist in Pakistan. */
export function checkShopDraft(body: string, country: string | null): string[] {
  return [
    ...(/^(hello|hi|dear|assalam)/i.test(body.trim()) ? [] : ['Start with a greeting, such as "Hello,".']),
    ...(/\bklyron\b/i.test(body.replace(/\S*klyronstudio\.com\S*/gi, "")) ? [] : ["Say who is writing: Klyron, a software agency in Karachi."]),
    ...(country !== "PK" && /jazzcash|easypaisa|pakistani bank/i.test(body) ? ["JazzCash, Easypaisa and Pakistani banks mean nothing to this shop. Leave them out."] : []),
    ...(/businesses like yours|shops like yours|\b(we have|our) (\w+ )?experience/i.test(body) ? ["Don't claim experience with similar businesses. Use only the approved sentences about past work."] : []),
    ...(/you('re| are) (looking for|planning|hoping)|you (want|need) a /i.test(body) ? ["This shop never said what it wants. Say what a website could do, not what they are looking for."] : []),
    ...(/\bwe (have )?(recently|just)\b|["“]We (re)?(built|designed)/i.test(body) ? ["Use the past-work sentence on its own, without quotation marks or words such as 'recently'."] : []),
    ...(/\b(40[0-9]|429|50[0-9])\b|robots\.txt|timed? ?out/i.test(body) ? ["Leave out error codes. A site that refused our check may work for customers."] : []),
  ]
}

/** Outreach rules by country. Anything not listed is blocked. `email` is the address we would write to. */
export function emailRule(country: string | null, company: string | null = null, email?: string): { allowed: boolean; note: string } {
  switch (country) {
    case "PK":
      return { allowed: true, note: "Pakistan: low volume, published business addresses only" }
    case "US":
      return { allowed: true, note: "US: marked as marketing, with a postal address and a way to say no" }
    case "GB":
      // Sole traders and ordinary partnerships need consent first, and a free mailbox may be a person's own.
      if (!company) return { allowed: false, note: "UK: not confirmed as a limited company, so emailing it needs consent" }
      if (email && FREEMAIL.has(email.split("@")[1])) return { allowed: false, note: "UK: only a personal-style address is known, so emailing it needs consent" }
      return { allowed: true, note: "UK: active limited company, at its own address" }
    default:
      return { allowed: false, note: "This country hasn't been researched" }
  }
}

/** Goes under every outreach email: who we are, where the address came from, and how to say no. `byHand` is for leads a person added themselves. */
export function footer(name: string, address: string, country: string | null = null, byHand = false) {
  const marketing = country === "GB" || country === "US" ? "This is a marketing email from Klyron. " : ""
  const register = country === "GB" ? " I checked your company on the public Companies House register." : ""
  return `${name}\nKlyron, www.klyronstudio.com\n${address}\n\n${marketing}${byHand ? "I found your business's email on a public listing or on your own website." : "I found your shop's email in Overture Maps, a public map dataset, or on your own website."}${register} If you'd rather not hear from us, reply "no" and we won't contact you again.`
}
