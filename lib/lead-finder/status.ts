/**
 * Where a found lead is, in words a person uses. Pure: no database, so it runs under `node --test`
 * and is shared by the page, the bulk bar, the Excel file and the MCP tools.
 */

export const GOOD_SCORE = 50

export type Status = "new" | "review" | "approved" | "sent" | "notfit" | "never"
export type StageName = "FOUND" | "CHECKED" | "ASSESSED" | "APPROVED" | "REJECTED" | "CONTACTED" | "NEVER" | "EXPIRED"

export const STATUSES: Record<Status, { label: string; stages: StageName[]; empty: [string, string] }> = {
  new: { label: "New", stages: ["FOUND", "CHECKED"], empty: ["No new leads", "Add a lead yourself, or use Find leads."] },
  review: { label: "To review", stages: ["ASSESSED"], empty: ["Nothing to review", "Judged leads wait here for you to decide."] },
  approved: { label: "Approved", stages: ["APPROVED"], empty: ["Nothing approved yet", "Approve a lead and it waits here, ready to send."] },
  sent: { label: "Sent", stages: ["CONTACTED"], empty: ["Nothing sent yet", "Leads you email or mark as sent appear here."] },
  notfit: { label: "Not a fit", stages: ["REJECTED"], empty: ["Nothing here", "Leads you rule out, or the AI skips, land here. You can move them back."] },
  never: { label: "Never contact", stages: ["NEVER"], empty: ["Nobody blocked", "Leads marked never to contact stay here for good."] },
}
export const STATUS_KEYS = Object.keys(STATUSES) as Status[]
export const isStatus = (value: unknown): value is Status => typeof value === "string" && Object.hasOwn(STATUSES, value)

export function statusOf({ stage }: { stage: string }): Status | "expired" {
  for (const key of STATUS_KEYS) if ((STATUSES[key].stages as string[]).includes(stage)) return key
  return "expired"
}

/** The stage a move to this status writes. */
export const stageFor = (to: Status): StageName => (to === "new" ? "CHECKED" : STATUSES[to].stages[0])

type Movable = { stage: string; kind: "SHOP" | "POST"; sentAt: Date | null; subject: string | null; body: string | null }

/** Null when the move is allowed, otherwise the reason it isn't. `blocked` is blockReason() for the lead. */
export function canMove(lead: Movable, to: Status, blocked: string | null): string | null {
  const from = statusOf(lead)
  if (from === "expired") return "This lead's details were deleted after 90 days."
  if (from === "never") return "Never contact can't be undone."
  if (from === to) return "It's already there."
  if (from === "sent" && lead.sentAt) return "The CRM really emailed this lead, so it stays in Sent."
  if (to === "approved") {
    if (lead.kind === "SHOP" && !lead.subject?.trim()) return "Add a subject before approving."
    if (!lead.body?.trim()) return "Write the message before approving."
    if (blocked) return blocked
  }
  return null
}

/** Where a lead goes after the AI judges it. The person can move it anywhere afterwards. */
export function aiFiling(verdict: "contact" | "skip" | "unsure", score: number, problem: string): { stage: "ASSESSED" | "REJECTED"; rejectReason: string | null } {
  if (verdict === "unsure" || (verdict === "contact" && score >= GOOD_SCORE)) return { stage: "ASSESSED", rejectReason: null }
  return { stage: "REJECTED", rejectReason: verdict === "contact" ? "AI: low score" : `AI: ${problem.trim()}`.slice(0, 120) }
}

/** A person's score. Empty means "no score of my own". */
export function parseScore(raw: unknown): number | null | "invalid" {
  if (raw === null || raw === undefined || String(raw).trim() === "") return null
  const n = Number(String(raw).trim())
  return Number.isInteger(n) && n >= 0 && n <= 100 ? n : "invalid"
}

/** The one-time move of old data into the six statuses. Null means it stays where it is. Mirrors the migration's SQL. */
export function migrationTarget(l: { stage: string; verdict: string | null; score: number | null; rejectReason: string | null }): { stage: string; rejectReason: string | null } | null {
  if (l.stage === "REJECTED" && l.rejectReason === "Never contact") return { stage: "NEVER", rejectReason: l.rejectReason }
  if (l.stage !== "ASSESSED") return null
  if (l.verdict === "SKIP") return { stage: "REJECTED", rejectReason: "AI: skipped" }
  if (l.verdict === "CONTACT" && (l.score ?? 0) < GOOD_SCORE) return { stage: "REJECTED", rejectReason: "AI: low score" }
  return null
}
