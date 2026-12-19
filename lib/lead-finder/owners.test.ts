import assert from "node:assert/strict"
import { test } from "node:test"

import { canTake, canWork, giveProblem, notYours, type Person } from "./owners.ts"

const owner: Person = { id: "o", role: "OWNER" }
const admin: Person = { id: "a", role: "ADMIN" }
const me: Person = { id: "me", role: "MEMBER" }
const kaarim: Person = { id: "k", role: "MEMBER", name: "Kaarim" }
const client: Person = { id: "c", role: "CLIENT" }

test("people work their own leads; Owner and Admin work every lead", () => {
  assert.equal(canWork(me, { ownerId: "me" }), true)
  assert.equal(canWork(me, { ownerId: "k" }), false)
  assert.equal(canWork(me, { ownerId: null }), false)
  assert.equal(canWork(admin, { ownerId: "k" }), true)
  assert.equal(canWork(owner, { ownerId: null }), true)
  assert.equal(canWork(client, { ownerId: "c" }), false)
})

test("only unassigned leads can be taken, and never by a client", () => {
  assert.equal(canTake(me, { ownerId: null }), true)
  assert.equal(canTake(me, { ownerId: "k" }), false)
  assert.equal(canTake(client, { ownerId: null }), false)
})

test("handing over", () => {
  assert.equal(giveProblem(me, { ownerId: "me" }, kaarim), null)
  assert.equal(giveProblem(admin, { ownerId: "k" }, me), null)
  assert.equal(giveProblem(me, { ownerId: "me" }, client), "Only team members can receive a lead.")
  assert.equal(giveProblem(me, { ownerId: "me" }, null), "Only team members can receive a lead.")
  assert.equal(giveProblem(me, { ownerId: "k" }, owner), "Only the lead's owner, or an Owner or Admin, can hand it over.")
  assert.equal(giveProblem(me, { ownerId: "me" }, me), "It's already theirs.")
})

test("refusal names the owner", () => {
  assert.equal(notYours("Kaarim"), "This is Kaarim's lead. Ask them to hand it over.")
  assert.equal(notYours(null), "This lead isn't assigned to anyone yet. Press Take it first.")
})
