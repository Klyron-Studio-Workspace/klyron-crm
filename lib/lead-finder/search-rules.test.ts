import assert from "node:assert/strict"
import { test } from "node:test"

import { MAX_WEB_FAILURES, nextState, startProblem, WEB_DOWN } from "./search-rules.ts"

test("one running or paused search per person", () => {
  assert.equal(startProblem([]), null)
  assert.equal(startProblem([{ label: "Karachi" }]), "You have a search running: Karachi. Stop it first.")
})

test("used-up AI allowance pauses for an hour", () => {
  const s = nextState("Rate limit reached: tokens per day (TPD)", 0)
  assert.deepEqual(s, { state: "PAUSED", minutes: 60, failures: 0, doing: "Paused: today's AI allowance is used up. Carries on by itself in an hour." })
})

test("web search failing pauses 30 minutes, then fails after three in a row", () => {
  assert.deepEqual(nextState(`${WEB_DOWN}: 503`, 0), { state: "PAUSED", minutes: 30, failures: 1, doing: "Paused: web search isn't answering. Tries again in 30 minutes." })
  assert.equal(nextState(`${WEB_DOWN}: 503`, MAX_WEB_FAILURES - 1).state, "FAILED")
})

test("anything else fails with its reason", () => {
  assert.deepEqual(nextState("Database went away", 0), { state: "FAILED", minutes: 0, failures: 0, doing: "Stopped because of a problem: Database went away" })
})
