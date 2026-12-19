import assert from "node:assert/strict"
import test from "node:test"

import { cleanEmail, cleanPhone, ownDomain, ownsSite, publicUrl } from "./contact.ts"
import { WORK } from "./prompt.ts"
import { checkDraft, checkEvidence, checkAiClaims, checkShopDraft, emailRule, footer, reachablePost, score } from "./rules.ts"
import { isPrivateAddress } from "./site.ts"

const body = "Hello, I couldn't find a website for your shop, and a listing says you have two branches. Would one page with both addresses help?"

test("evidence must be quoted word for word from the page it names", () => {
  const pages = new Map([[7, "Website:  none listed.\nOpen since 1974"]])
  assert.deepEqual(checkEvidence([{ page_id: 7, quote: "open since 1974" }], pages), [])
  assert.equal(checkEvidence([{ page_id: 7, quote: "open since 1980" }], pages).length, 1)
  assert.equal(checkEvidence([{ page_id: 8, quote: "open since 1974" }], pages).length, 1)
  assert.equal(checkEvidence([], pages).length, 1)
})

test("drafts can't carry prices, outside links, headcounts or placeholders", () => {
  assert.deepEqual(checkDraft("Your shop", body), [])
  for (const bad of ["Only Rs 5000.", "See www.example.com", "We're a team of four.", "Dear [name]", "Results guaranteed."]) assert.ok(checkDraft("Your shop", `${body} ${bad}`).length, bad)
})

test("scores add up to 100 and old posts count for less", () => {
  assert.equal(score({ need: 4, fit: 4, proof: 4 }, 20), 100)
  const now = Date.UTC(2026, 11, 1)
  assert.equal(reachablePost(new Date(now - 864e5), now), 20)
  assert.equal(reachablePost(new Date(now - 40 * 864e5), now), 0)
})

test("only researched countries may be emailed", () => {
  assert.ok(emailRule("PK").allowed)
  assert.ok(emailRule("US").allowed)
  for (const c of ["GB", "DE", null]) assert.equal(emailRule(c).allowed, false)
})

test("UK email goes only to confirmed companies at their own address", () => {
  assert.ok(emailRule("GB", "01234567", "info@shop.co.uk").allowed)
  assert.equal(emailRule("GB", null, "info@shop.co.uk").allowed, false)
  assert.equal(emailRule("GB", "01234567", "shop@gmail.com").allowed, false)
  for (const c of ["GB", "US"]) assert.match(footer("Kaarim", "Karachi", c), /marketing email from Klyron[\s\S]*reply "no"/)
  assert.match(footer("Kaarim", "Karachi", "PK"), /Overture Maps/)
  assert.doesNotMatch(footer("Kaarim", "Karachi", "PK", true), /Overture Maps/)
  assert.match(footer("Kaarim", "Karachi", "PK", true), /public listing[\s\S]*reply "no"/)
})

test("shop drafts greet, say who is writing, and keep Pakistani payments in Pakistan", () => {
  const good = "Hello, I'm writing from Klyron, a software agency in Karachi."
  assert.deepEqual(checkShopDraft(good, "US"), [])
  assert.equal(checkShopDraft("Your shop looks great. See www.klyronstudio.com", "PK").length, 2)
  assert.equal(checkShopDraft(`${good} We connect JazzCash.`, "GB").length, 1)
  assert.deepEqual(checkShopDraft(`${good} We connect JazzCash.`, "PK"), [])
  for (const claim of ["We have experience building custom sites for businesses like yours.", "You are looking for a first website.", "A possible domain returned a 403 error.", 'We recently "We built the first website."'])
    assert.equal(checkShopDraft(`${good} ${claim}`, "US").length, 1, claim)
})

test("contact details are cleaned and shared hosts never identify a shop", () => {
  assert.equal(cleanEmail("mailto:Info@Shop.PK?subject=x"), "info@shop.pk")
  assert.equal(cleanEmail("a@gamil.com"), null)
  assert.equal(cleanPhone("0321 1234567", "PK"), "+923211234567")
  assert.equal(ownDomain("https://www.facebook.com/shop"), null)
  assert.equal(ownsSite({ name: "New Threads", phones: [], emails: [] }, { url: "https://sharpthreads.pk", title: "Sharp Threads", text: "" }), false)
})

test("listed websites can't point the server at private addresses", () => {
  for (const url of ["http://127.0.0.1", "http://localhost", "http://shop.pk:8080", "file:///etc/passwd", "http://[::1]/"]) assert.equal(publicUrl(url), null, url)
  for (const ip of ["127.0.0.1", "10.0.0.5", "169.254.169.254", "192.168.1.1", "172.20.0.1", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "2002:7f00:1::"]) assert.ok(isPrivateAddress(ip), ip)
  for (const ip of ["93.184.216.34", "2606:2800:220:1::1"]) assert.equal(isPrivateAddress(ip), false, ip)
})

test("AI drafts can't invent past work or say a shop has no website", () => {
  for (const sentence of WORK) assert.deepEqual(checkAiClaims(`${body} ${sentence}`), [], sentence)
  assert.deepEqual(checkAiClaims(`${body} We could build you a simple page.`), [])
  for (const bad of ["We built a bakery site for Digitalix Studios that now receives orders.", "We recently built stores like yours.", "Our clients love us.", "I saw that your shop does not have a website listed.", "Your shop has no website.", `${WORK[0]} We also built a bakery site.`]) assert.ok(checkAiClaims(`${body} ${bad}`).length, bad)
})
