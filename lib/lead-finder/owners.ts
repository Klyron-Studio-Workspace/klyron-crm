/**
 * Who may do what with a found lead. Pure, so it's unit-tested (owners.test.ts).
 * Reading is open to everyone with the leads permission; working a lead is for its owner, Owners and Admins.
 */

export type Role = "OWNER" | "ADMIN" | "MEMBER" | "CLIENT"
export type Person = { id: string; role: Role; name?: string }
type Owned = { ownerId: string | null }

const isBoss = (p: Person) => p.role === "OWNER" || p.role === "ADMIN"
export const isTeam = (p: Person) => p.role !== "CLIENT"

export const canWork = (user: Person, lead: Owned) => isTeam(user) && (isBoss(user) || lead.ownerId === user.id)

export const canTake = (user: Person, lead: Owned) => isTeam(user) && lead.ownerId === null

export function giveProblem(user: Person, lead: Owned, to: Person | null): string | null {
  if (!canWork(user, lead)) return "Only the lead's owner, or an Owner or Admin, can hand it over."
  if (!to || !isTeam(to)) return "Only team members can receive a lead."
  if (lead.ownerId === to.id) return "It's already theirs."
  return null
}

export const notYours = (ownerName: string | null) =>
  ownerName ? `This is ${ownerName}'s lead. Ask them to hand it over.` : "This lead isn't assigned to anyone yet. Press Take it first."
