/**
 * Who may use or manage a WhatsApp account. Pure, so it's unit-tested (access.test.ts).
 * The company account is for the whole active team; a personal account is only for its owner.
 */

export type WaPerson = { id: string; role: "OWNER" | "ADMIN" | "MEMBER" | "CLIENT"; status?: "ACTIVE" | string }
export type WaAccountRef = { id: string; kind: "COMPANY" | "PERSONAL"; userId: string | null }

export const COMPANY_ACCOUNT_ID = "company"

const isActive = (user: WaPerson) => (user.status ?? "ACTIVE") === "ACTIVE"
const isTeam = (user: WaPerson) => user.role !== "CLIENT"
const isBoss = (user: WaPerson) => user.role === "OWNER" || user.role === "ADMIN"

export function canUseAccount(user: WaPerson, account: WaAccountRef): boolean {
  if (!isActive(user) || !isTeam(user)) return false
  if (account.kind === "COMPANY") return true
  return account.userId === user.id
}

export function canManageAccount(user: WaPerson, account: WaAccountRef): boolean {
  if (!isActive(user)) return false
  if (account.kind === "COMPANY") return isBoss(user)
  return account.userId === user.id
}

export function accountLabel(account: WaAccountRef & { ownerName?: string | null }): string {
  if (account.kind === "COMPANY") return "Company WhatsApp"
  return account.ownerName ? `${account.ownerName}'s personal WhatsApp` : "Personal WhatsApp"
}
