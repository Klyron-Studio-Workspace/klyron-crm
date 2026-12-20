import assert from "node:assert/strict"
import { test } from "node:test"

import { accountLabel, canManageAccount, canUseAccount, COMPANY_ACCOUNT_ID, type WaAccountRef, type WaPerson } from "./access.ts"

const owner: WaPerson = { id: "o", role: "OWNER" }
const admin: WaPerson = { id: "a", role: "ADMIN" }
const member: WaPerson = { id: "m", role: "MEMBER" }
const client: WaPerson = { id: "c", role: "CLIENT" }
const suspended: WaPerson = { id: "s", role: "MEMBER", status: "SUSPENDED" }

const company: WaAccountRef = { id: COMPANY_ACCOUNT_ID, kind: "COMPANY", userId: null }
const memberPersonal: WaAccountRef = { id: "p-m", kind: "PERSONAL", userId: "m" }

test("company is for the whole team", () => {
  assert.equal(canUseAccount(owner, company), true)
  assert.equal(canUseAccount(admin, company), true)
  assert.equal(canUseAccount(member, company), true)
  assert.equal(canUseAccount(client, company), false)
  assert.equal(canUseAccount(suspended, company), false)
})

test("a missing status counts as active; any other status is refused", () => {
  assert.equal(canUseAccount({ id: "x", role: "MEMBER" }, company), true)
  assert.equal(canUseAccount({ id: "x", role: "MEMBER", status: "ACTIVE" }, company), true)
  assert.equal(canUseAccount({ id: "x", role: "MEMBER", status: "active" }, company), false)
})

test("personal is only for its owner", () => {
  assert.equal(canUseAccount(member, memberPersonal), true)
  assert.equal(canUseAccount(owner, memberPersonal), false)
  assert.equal(canUseAccount(admin, memberPersonal), false)
  assert.equal(canUseAccount(client, { id: "p-c", kind: "PERSONAL", userId: "c" }), false)
})

test("managing: company for Owner and Admin; personal only for its own user", () => {
  assert.equal(canManageAccount(owner, company), true)
  assert.equal(canManageAccount(admin, company), true)
  assert.equal(canManageAccount(member, company), false)
  assert.equal(canManageAccount(member, memberPersonal), true)
  assert.equal(canManageAccount(owner, memberPersonal), false)
})

test("labels", () => {
  assert.equal(accountLabel(company), "Company WhatsApp")
  assert.equal(accountLabel({ ...memberPersonal, ownerName: "Asim" }), "Asim's personal WhatsApp")
  assert.equal(accountLabel({ ...memberPersonal, ownerName: null }), "Personal WhatsApp")
})
