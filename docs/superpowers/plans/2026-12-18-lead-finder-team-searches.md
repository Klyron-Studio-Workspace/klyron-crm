# Lead finder team searches Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each team member runs their own lead finder search, side by side, until the city is used up; every found lead has one owner; the team can look.

**Architecture:** Searches are rows in `scout_search`, run by an in-process runner (`lib/lead-finder/searches.ts`) that claims shops with a conditional update. Ownership rules live in a pure module (`owners.ts`) that every action in `manage.ts` consults.

**Tech Stack:** Next.js 16 App Router, Prisma 7 on MariaDB, Base UI, node:test.

**Spec:** `docs/superpowers/specs/2026-12-18-lead-finder-team-searches-design.md`

## Global Constraints

- One RUNNING or PAUSED search per person. Owner/Admin may stop anyone's.
- Batch size stays `BATCH = 20`. Shared AI limiter: 2 calls at a time.
- AI allowance used up → PAUSED, retry in 1 hour. Web search failing → PAUSED 30 minutes, FAILED after 3 in a row.
- Team-wide stays: 10 emails / 24 h, do-not-contact list, 90-day purge, country rules.
- Copy from the spec's errors table is used verbatim.
- Pure modules (`owners.ts`, `search-rules.ts`) import nothing with `server-only` or `@/`.

## Review Focus

- Two people press Take it at once: exactly one wins (conditional update on `ownerId IS NULL`); the other gets "<name> took this lead just now."
- A search is stopped while it holds claims: its claims are released at once, so a colleague's search can take those shops.
- The server restarts mid-shop: the shop's old RECORD/SEARCH/SITE pages are deleted before it is checked again (no doubled pages).
- A Member opens a bulk action over mixed leads: only their own change; the message counts the rest ("2 belong to someone else").
- An owner's account is deleted: `onDelete: SetNull` makes the leads Unassigned and ends that person's searches (cascade).

---

### Task 1: Ownership rules (pure)
**Files:** Create `lib/lead-finder/owners.ts`, `lib/lead-finder/owners.test.ts`; modify `package.json` test script.
**Produces:** `type Person = { id: string; role: "OWNER" | "ADMIN" | "MEMBER" | "CLIENT"; name?: string }`, `canWork(user: Person, lead: { ownerId: string | null }): boolean`, `canTake(user, lead): boolean`, `giveProblem(user: Person, lead, to: Person | null): string | null`, `notYours(ownerName: string | null): string`.
- [ ] Tests: own lead true; colleague's false; unassigned false for Member, true for Admin; Owner/Admin true on any; Client false; `canTake` only when unassigned and not Client; giving to a Client → "Only team members can receive a lead."; Member giving a colleague's lead → refusal; `notYours("Kaarim")` = "This is Kaarim's lead. Ask them to hand it over."
- [ ] Implement, run `npm test`, commit.

### Task 2: Schema and migration
**Files:** `prisma/schema.prisma`, `prisma/migrations/20261218180000_lead_finder_searches/migration.sql`.
- [ ] Enums `ScoutSearchKind { SHOPS REDDIT JUDGE }`, `ScoutSearchState { RUNNING PAUSED DONE STOPPED FAILED }`; model `ScoutSearch` (`scout_search`) with the spec's fields, owner FK cascade, indexes `[ownerId, state]`, `[state, retryAt]`.
- [ ] `ScoutLead.ownerId` (FK User, SetNull), `claimedBy` VarChar(30); indexes `[ownerId, stage]`, `[claimedBy]`, `[area, stage, claimedBy]`; back-relations on User.
- [ ] Migration via `prisma migrate diff`, plus `UPDATE scout_lead SET ownerId = addedById WHERE addedById IS NOT NULL AND addedById IN (SELECT id FROM user)`.
- [ ] `prisma validate`, `prisma migrate deploy` locally, commit.

### Task 3: Search runner
**Files:** Create `lib/lead-finder/search-rules.ts` (+ test), `lib/lead-finder/searches.ts`; modify `jobs.ts`, `leads.ts` (`addShop`/`addPost` take `ownerId`), `lib/scheduler.ts`, `instrumentation.ts`.
**Produces:** `startSearch(user, kind: "shops" | "reddit" | "judge", area?: AreaKey): Promise<string[]>`, `stopSearch(user, id): Promise<string[]>`, `activeSearches()`, `latestSearchOf(userId)`, `resumeSearches()`, `tickSearches()`; pure `pauseFor(error: string): { minutes: number; message: string } | null`, `startProblem(active: { area: string | null }[]): string | null`.
- [ ] Tests for the pure rules (AI allowance → 60 min; web search → 30 min; other → null; second search refused with "You have a search running: Karachi. Stop it first.").
- [ ] Steps in `jobs.ts` take a `Run` (search row + abort signal + say/add helpers that persist); `checkShops` claims with `updateMany` then reads back by `claimedBy`; sets `ownerId`, clears `claimedBy`, deletes old pages first; `judge` limited to the search owner's leads; shops loop until no unclaimed FOUND shops; city list download behind a per-city promise lock, at most once per search.
- [ ] AI limiter (2 at a time) around `judgeLead` in the runner.
- [ ] Release claims on stop/fail; on start-up release stale claims and resume RUNNING; scheduler resumes PAUSED whose `retryAt` passed.
- [ ] Database test script `scripts/test-search-claims.mjs`: two concurrent claimers over 50 test shops → each claimed once; clean up after.
- [ ] tsc, test, commit.

### Task 4: Actions respect owners; take and give
**Files:** `lib/lead-finder/manage.ts`, `lib/actions/lead-finder.ts`, `lib/lead-finder/filters.ts`, `filter-keys.ts`.
**Produces:** `workProblem(actor, id): Promise<string | null>`, `takeLead(actor, id): Promise<string[]>`, `giveLead(actor, id, toId): Promise<string[]>`; `Scope = "mine" | "all" | "unassigned"`, `scopeWhere(scope, userId)`, filter key `owner`.
- [ ] Every mutating function in `manage.ts` starts with `workProblem`; actions for judge, draft, email and undo call it too; bulk message groups "belong to someone else".
- [ ] History words for `take` and `give`.
- [ ] Actions `takeLeadAction`, `giveLeadAction`, `startSearchAction`, `stopSearchAction` (replace `runFinderJob`).
- [ ] tsc, commit.

### Task 5: Page
**Files:** `app/(crm)/productivity/lead-finder/page.tsx`, `export/route.ts`, `components/lead-finder/*`.
- [ ] Scope switch (default mine), Owner column + filter on Everyone; To do counts own leads; export honours scope.
- [ ] Panel: owner line, Take it / Give to…, read-only when the user can't work it (no forms, no move, no AI, no delete).
- [ ] Searches bar (every RUNNING/PAUSED search, Stop on own or all for Owner/Admin, own latest log under Details); Find leads dialog uses your search.
- [ ] tsc, lint, browser check, commit.

### Task 6: MCP, docs, verification
**Files:** `lib/mcp/lead-finder.ts`, `CONTEXT.md`.
- [ ] `run_lead_search` per caller; `take_found_lead`, `give_found_lead`; `list_found_leads` `owner` param (default `me`).
- [ ] CONTEXT.md lead finder section.
- [ ] `npm test && npx tsc --noEmit && npm run lint`, claims script, restart check, browser check; commit.
