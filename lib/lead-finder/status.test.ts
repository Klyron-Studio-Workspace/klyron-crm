import assert from "node:assert/strict"
import { test } from "node:test"

import { aiFiling, canMove, migrationTarget, parseScore, stageFor, statusOf } from "./status.ts"

const lead = (over: Partial<Parameters<typeof canMove>[0]> = {}): Parameters<typeof canMove>[0] =>
  ({ stage: "ASSESSED", kind: "SHOP", sentAt: null, subject: "Hello there", body: "A message body", ...over })

test("statusOf maps every stage to one status", () => {
  assert.equal(statusOf({ stage: "FOUND" }), "new")
  assert.equal(statusOf({ stage: "CHECKED" }), "new")
  assert.equal(statusOf({ stage: "ASSESSED" }), "review")
  assert.equal(statusOf({ stage: "APPROVED" }), "approved")
  assert.equal(statusOf({ stage: "CONTACTED" }), "sent")
  assert.equal(statusOf({ stage: "REJECTED" }), "notfit")
  assert.equal(statusOf({ stage: "NEVER" }), "never")
  assert.equal(statusOf({ stage: "EXPIRED" }), "expired")
})

test("stageFor gives the stage a move writes", () => {
  assert.equal(stageFor("new"), "CHECKED")
  assert.equal(stageFor("review"), "ASSESSED")
  assert.equal(stageFor("notfit"), "REJECTED")
})

test("canMove refuses moves out of never contact", () => {
  assert.equal(canMove(lead({ stage: "NEVER" }), "review", null), "Never contact can't be undone.")
})

test("canMove keeps emails the CRM really sent in Sent", () => {
  assert.match(canMove(lead({ stage: "CONTACTED", sentAt: new Date() }), "review", null)!, /really emailed/)
  assert.equal(canMove(lead({ stage: "CONTACTED" }), "review", null), null)
})

test("canMove checks what approving needs", () => {
  assert.match(canMove(lead({ subject: null }), "approved", null)!, /subject/)
  assert.match(canMove(lead({ body: " " }), "approved", null)!, /message/)
  assert.equal(canMove(lead(), "approved", "On the do-not-contact list"), "On the do-not-contact list")
  assert.equal(canMove(lead({ kind: "POST", subject: null }), "approved", null), null)
})

test("canMove refuses a move to where it already is", () => {
  assert.equal(canMove(lead(), "review", null), "It's already there.")
  assert.equal(canMove(lead(), "notfit", null), null)
  assert.equal(canMove(lead({ stage: "EXPIRED" }), "review", null), "This lead's details were deleted after 90 days.")
})

test("aiFiling files the AI's verdict", () => {
  assert.deepEqual(aiFiling("contact", 72, "x"), { stage: "ASSESSED", rejectReason: null })
  assert.deepEqual(aiFiling("contact", 40, "x"), { stage: "REJECTED", rejectReason: "AI: low score" })
  assert.deepEqual(aiFiling("unsure", 30, "x"), { stage: "ASSESSED", rejectReason: null })
  assert.deepEqual(aiFiling("skip", 80, "has a site"), { stage: "REJECTED", rejectReason: "AI: has a site" })
  assert.equal(aiFiling("skip", 80, "y".repeat(300)).rejectReason!.length, 120)
})

test("parseScore accepts whole numbers from 0 to 100", () => {
  assert.equal(parseScore(""), null)
  assert.equal(parseScore(null), null)
  assert.equal(parseScore("55"), 55)
  assert.equal(parseScore(0), 0)
  assert.equal(parseScore("101"), "invalid")
  assert.equal(parseScore("4.5"), "invalid")
  assert.equal(parseScore("abc"), "invalid")
})

test("migrationTarget moves old data into the new statuses", () => {
  assert.deepEqual(migrationTarget({ stage: "REJECTED", verdict: null, score: null, rejectReason: "Never contact" }), { stage: "NEVER", rejectReason: "Never contact" })
  assert.deepEqual(migrationTarget({ stage: "ASSESSED", verdict: "SKIP", score: 70, rejectReason: null }), { stage: "REJECTED", rejectReason: "AI: skipped" })
  assert.deepEqual(migrationTarget({ stage: "ASSESSED", verdict: "CONTACT", score: 30, rejectReason: null }), { stage: "REJECTED", rejectReason: "AI: low score" })
  assert.equal(migrationTarget({ stage: "ASSESSED", verdict: "UNSURE", score: 20, rejectReason: null }), null)
  assert.equal(migrationTarget({ stage: "ASSESSED", verdict: "CONTACT", score: 60, rejectReason: null }), null)
})
