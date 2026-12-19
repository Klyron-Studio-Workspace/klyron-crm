/** Pure rules for lead finder searches (searches.ts). Unit-tested in search-rules.test.ts. */

export const MAX_WEB_FAILURES = 3
export const LOG_LINES = 200
/** Errors from checking shops start with this when web search itself is down. */
export const WEB_DOWN = "Web search stopped working"

/** Refuses a second running or paused search for the same person. */
export const startProblem = (active: { label: string }[]) =>
  active.length ? `You have a search running: ${active[0].label}. Stop it first.` : null

export type After = { state: "PAUSED" | "FAILED"; minutes: number; failures: number; doing: string }

/** What a search does after an error. `failures` counts web search failures in a row before this one. */
export function nextState(message: string, failures: number): After {
  if (/tokens per day|requests per day/i.test(message)) {
    return { state: "PAUSED", minutes: 60, failures, doing: "Paused: today's AI allowance is used up. Carries on by itself in an hour." }
  }
  if (message.startsWith(WEB_DOWN)) {
    const n = failures + 1
    if (n >= MAX_WEB_FAILURES) return { state: "FAILED", minutes: 0, failures: n, doing: `Stopped: web search failed ${n} times in a row. ${message}` }
    return { state: "PAUSED", minutes: 30, failures: n, doing: "Paused: web search isn't answering. Tries again in 30 minutes." }
  }
  return { state: "FAILED", minutes: 0, failures, doing: `Stopped because of a problem: ${message}`.slice(0, 255) }
}

/** A short per-minute limit from the AI: wait and try the same lead again. */
export const isMinuteLimit = (message: string) => /rate.?limit|per minute|429/i.test(message) && !/per day/i.test(message)
