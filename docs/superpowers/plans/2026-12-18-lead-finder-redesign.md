# Lead finder redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the lead finder into a page a person can fully drive by hand: a table with six statuses, a side panel where everything is editable, bulk actions. Give the AI (MCP) the same actions.

**Architecture:**
- Pure status rules live in `lib/lead-finder/status.ts`. They are unit tested.
- Database-touching lead actions live in `lib/lead-finder/manage.ts`.
- Server actions, the bulk bar and the MCP tools all call only those two modules.
- The page is a server component that reads filters from the address. It renders a client table, and a side panel that opens from `?lead=`.

**Tech Stack:** Next.js 16 App Router (server actions), Prisma 7 on MySQL, Base UI and shadcn components, zod 4, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-18-lead-finder-redesign-design.md`

## Global Constraints

- No new npm dependencies. The checkbox is built on `@base-ui/react`, which is already installed.
- Every mutation calls `logEvent` with `action: "lead_finder.<verb>"` and `entity: { type: "scout_lead", id }`.
- `GOOD_SCORE` = 50. `DAILY_LIMIT` = 10 emails per 24 hours for the team. Body is at most 900 characters, subject at most 80.
- These still wait for `/approvals` when the AI asks for them: `email_found_lead`, `never_contact_found_lead`, `delete_found_lead`, and `move_found_lead` with `to: "never"`. `approve_found_lead` runs directly.
- These rules are unchanged: country email rules (`emailRule`), the do-not-contact list (`scoutBlock`), claim-first sending, and the 90-day cleanup.
- Copy is plain English, short sentences, in the app's existing voice. No exclamation marks.
- Table names keep the lowercase `@@map`.

## Review Focus

1. **Moving a lead the CRM really emailed out of Sent.** It must be refused with a clear reason. *Test:* `canMove` with `sentAt` set → refused.
2. **Approving a UK shop that isn't a confirmed company, or a blocked lead.** It must be refused with the block reason, both by hand and by bulk move. *Test:* `canMove` to `approved` with a block reason → refused.
3. **Moving out of Never contact.** It must always be refused. *Test:* `canMove` from `NEVER`.
4. **A lead moved by someone else while the panel is open.** The save is refused with "This lead changed since you opened it". `moveLead` guards on the old stage.
5. **A score outside 0 to 100, or not a whole number.** It is rejected. *Test:* `parseScore`.

---

### Task 1: Status rules

**Files:**
- Create: `lib/lead-finder/status.ts`
- Test: `lib/lead-finder/status.test.ts` (add to `npm test` in `package.json`)

**Interfaces:**
- Produces:
  - `type Status = "new" | "review" | "approved" | "sent" | "notfit" | "never"`
  - `STATUSES: Record<Status, { label: string; stages: ScoutStageName[]; next: string; empty: [string, string] }>`. Labels: New, To review, Approved, Sent, Not a fit, Never contact.
  - `statusOf(lead: { stage: string }): Status | "expired"`
  - `canMove(lead: { stage: string; kind: "SHOP" | "POST"; sentAt: Date | null; subject: string | null; body: string | null }, to: Status, blocked: string | null): string | null`. Returns null when the move is allowed, or the reason it isn't.
  - `aiFiling(verdict: "contact" | "skip" | "unsure", score: number, problem: string): { stage: "ASSESSED" | "REJECTED"; rejectReason: string | null }`
  - `stageFor(to: Status): ScoutStageName`. For `"new"` the target is `"CHECKED"`.
  - `parseScore(raw: unknown): number | null | "invalid"`. An empty value gives null.
  - `migrationTarget(lead: { stage: string; verdict: string | null; score: number | null; rejectReason: string | null }): { stage: string; rejectReason: string | null } | null`

- [ ] **Step 1: Write the failing tests.** Cases:
  - `statusOf` maps FOUND and CHECKED → new, ASSESSED → review, REJECTED → notfit, NEVER → never, EXPIRED → expired.
  - `canMove`:
    - From NEVER → "Never contact can't be undone".
    - From CONTACTED with `sentAt` set → refused. Without `sentAt` → allowed.
    - To approved for a shop with no subject → refused.
    - To approved with `blocked` = "On the do-not-contact list" → that reason.
    - To approved for a post with a body → allowed.
    - To the same status → "It's already there".
  - `aiFiling`:
    - `("contact", 72)` → ASSESSED.
    - `("contact", 40)` → REJECTED, with "AI: low score".
    - `("unsure", 30)` → ASSESSED.
    - `("skip", 80, "has a site")` → REJECTED, with "AI: has a site" (cut to 120 characters).
  - `parseScore`: "" → null, "55" → 55, "101" → "invalid", "4.5" → "invalid".
  - `migrationTarget`:
    - REJECTED with "Never contact" → NEVER.
    - ASSESSED SKIP → REJECTED with "AI: skipped".
    - ASSESSED CONTACT 30 → REJECTED with "AI: low score".
    - ASSESSED UNSURE → null.
- [ ] **Step 2: Run the tests.** Run `node --experimental-strip-types --test lib/lead-finder/status.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement `status.ts`.** No `server-only` or `@/` imports (it runs under `node --test`), like `rules.ts`.
- [ ] **Step 4: Run the tests again.** Expected: PASS.

### Task 2: Schema and migration

**Files:**
- Modify: `prisma/schema.prisma`, in the `ScoutStage` and `ScoutLead` blocks.
- Create: `prisma/migrations/20261218120000_lead_finder_control/migration.sql`

**Changes:**
- Add `NEVER` to `ScoutStage`.
- Add these fields to `ScoutLead`:
  - `notes String? @db.Text`
  - `myScore Int?`
  - `myReason String? @db.VarChar(500)`
  - `scoredById String? @db.VarChar(40)`
  - `sendToId String? @db.VarChar(40)`
  - `addedById String? @db.VarChar(40)`
  - `updatedAt DateTime @default(now()) @updatedAt`
- Add `@@index([stage, foundAt])`.

- [ ] **Step 1: Edit the schema.** Generate the DDL with `npx prisma migrate diff --from-schema <old schema copy> --to-schema prisma/schema.prisma --script`, run against a copy of the old schema taken from `git show HEAD:prisma/schema.prisma`.
- [ ] **Step 2: Append the data updates** that implement `migrationTarget`:
  - `UPDATE scout_lead SET stage='NEVER' WHERE stage='REJECTED' AND rejectReason='Never contact'`
  - Skip → `REJECTED` with 'AI: skipped'.
  - Contact under 50 → `REJECTED` with 'AI: low score'.
- [ ] **Step 3: Validate.** Run `npx prisma validate && npx prisma generate`. Expected: success.

### Task 3: Storage changes in leads, judge and jobs

**Files:** modify `lib/lead-finder/leads.ts`, `lib/lead-finder/judge.ts`, `lib/lead-finder/jobs.ts`

**Interfaces:**
- Consumes: `aiFiling` and `stageFor` from Task 1.
- Produces:
  - `saveAssessment` files the lead with `aiFiling`. A `contact` with a good score still stays ASSESSED.
  - `neverContact` sets stage `NEVER`.
  - `emailsOf(lead)` puts the contact `sendToId` first when it is an email.
  - `NEVER` is removed (use the stage).
  - `undo` works with the new stages.
  - `judgeLead` also accepts NEW-stage leads (`FOUND` / `CHECKED`) and logs `lead_finder.judge` with `systemActor` or the user.
  - `draftLead(id, signal?): Promise<{ saved: true } | { saved: false; why: string }>` in `judge.ts` writes only subject and body (any stage except SENT, NEVER and EXPIRED).
  - Jobs log one `lead_finder.found` event per run, with counts.
  - `waitingWhere` drops the "approved draft missing" branch, so it is `stage: CHECKED` only.

- [ ] **Step 1: Make the edits.**
- [ ] **Step 2: Type-check.** Run `npx tsc --noEmit`. Expected: errors only in files that later tasks replace (page, detail, export, mcp).

### Task 4: Management functions

**Files:** create `lib/lead-finder/manage.ts`

**Interfaces** (all are `async`; `actor` = `CurrentUser`; each returns `string[]` of problems, empty on success, unless noted):
- `addLead(actor, input: NewLeadInput): Promise<{ id: string } | { problems: string[] }>`
  - `NewLeadInput` = `{ kind: "SHOP"; name; category; email?; phone?; website?; address?; place: AreaKey | CountryCode } | { kind: "POST"; network; url; author?; text; postedAt? }`.
  - Warns with a problem when an email or phone is already held by another lead.
- `updateDetails(actor, id, fields: Partial<{ name; category; address; website; url; author; text; postedAt; place }>)`
- `setContacts(actor, id, contacts: { kind: "EMAIL" | "PHONE"; value: string }[], sendTo?: string)`. Values are cleaned with `cleanEmail` / `cleanPhone`. Blocked values are refused.
- `moveLead(actor, id, to: Status, opts?: { reason?: string; seenStage?: string })`. Uses `canMove`. NEVER goes through `neverContact`. "new" clears the judgement fields.
- `setMyScore(actor, id, score: number | null, reason: string)`
- `saveMessage(actor, id, subject: string, body: string)`. Runs `checkDraft`. Refused when the lead is in SENT, NEVER or EXPIRED.
- `addNote(actor, id, text: string)`. Appends `"<date> <name>: text"` to `notes`, and logs.
- `deleteLead(actor, id)`
- `historyOf(id): Promise<{ at: Date; who: string; what: string }[]>`. Reads events for the entity and turns the action names into plain words.
- `bulk(ids: string[], run: (id) => Promise<string[]>): Promise<{ done: number; failed: { reason: string; count: number }[] }>`

- [ ] **Step 1: Implement.** Use `updateMany` guarded on `stage` (from `seenStage`, or the current stage) for every write. Use `GONE` = "This lead changed since you opened it. Reload it."
- [ ] **Step 2: Type-check** `manage.ts`. Expected: clean.

### Task 5: Filters, paging and export

**Files:** rewrite `lib/lead-finder/filters.ts` and `lib/lead-finder/filter-keys.ts`; modify `app/(crm)/productivity/lead-finder/export/route.ts`

**Interfaces:**
- `FILTER_KEYS = ["q", "place", "type", "score", "ai", "source"]`
- `readFilters(get)`, as now.
- `tabWhere(tab: Status | "all")`. "all" excludes EXPIRED.
- `filterWhere(filters)`:
  - `score` uses `myScore`, or `score` when `myScore` is null (an `OR`).
  - `ai`: contact / unsure / skip / none (`verdict: null`).
  - `source`: map (`source` starts with "Overture"), reddit (`category: "reddit"`, kind POST), hand (`addedById` not null).
- `readSort(raw): { orderBy; key: "score" | "name" | "found"; dir: "asc" | "desc" }`. Default is score descending, then found descending.
- `PAGE_SIZE = 50`.
- The export route takes `tab` in place of `view`. Its "Status" column uses `STATUSES[statusOf(l)].label`, and its "Score" column is `myScore ?? score`.

- [ ] **Step 1: Implement**, then type-check.

### Task 6: Server actions

**Files:** rewrite `lib/actions/lead-finder.ts`

**Interfaces:** each is `(prev: FormState, f: FormData) => Promise<FormState>` and calls `requireFinder()`. They call `revalidatePath(PAGE)` and return `{ ok: true, message }`, or `{ error }`:
- `addLeadAction`. On success it redirects to `PAGE?tab=new&lead=<id>`. If the "judge" tick box is on, it runs `judgeLead` first.
- `saveDetailsAction`, `saveContactsAction`, `moveLeadAction` (fields `id`, `to`, `reason`, `seenStage`), `saveScoreAction`, `saveMessageAction`, `approveAction` (saves the message, then moves to approved), `addNoteAction`, `deleteLeadAction`.
- `judgeOneAction`, `draftOneAction`. Before running the AI they check `isLeadAiConfigured()`.
- `bulkAction`. Fields: `ids` (comma separated, at most 200), `do` (move / judge / delete), `to`. It returns a message such as "Moved 8. 2 couldn't move: No published email."
- `emailFoundLead`, `runFinderJob`, `saveFinderSender`, `undoFoundLead`: kept.

- [ ] **Step 1: Implement**, then type-check.

### Task 7: Page and UI

**Files:**
- Create:
  - `components/ui/checkbox.tsx` (Base UI `Checkbox`, in shadcn base-vega style)
  - `components/lead-finder/lead-table.tsx` (client: rows, selection, bulk bar, sort links, paging)
  - `components/lead-finder/lead-panel.tsx` (server: loads the lead and renders the client `PanelShell` sheet)
  - `components/lead-finder/panel-sections.tsx` (client forms: details, contacts, message, score, notes, AI buttons, status select)
  - `components/lead-finder/add-lead-dialog.tsx`, `components/lead-finder/find-leads-dialog.tsx`
  - `components/lead-finder/next-step.tsx`
- Modify:
  - `app/(crm)/productivity/lead-finder/page.tsx`
  - `components/lead-finder/filters.tsx` (adds the AI says and Source filters; export link uses `tab`)
  - `components/lead-finder/forms.tsx` (keeps `SendForm`, `CopyReply`, `PastePostForm`, `SenderForm`, `JobButton`, `GetMoreForm`, `AutoRefresh`; drops `ReviewForm`, `MarkSentForm`)
- Delete: `components/lead-finder/detail.tsx`. `tools.tsx` shrinks to `JobStatus` and `SenderDetails`.

**Behaviour:** as spec section 6.
- Address params: `tab`, the filters, `sort`, `dir`, `page`, `lead`, plus `view=sender` for Sender details.
- The panel's ‹ › arrows step through the ids of the current page.
- Closing the panel removes `lead` from the address.

- [ ] **Step 1: Build the components**, then type-check and lint (`npx tsc --noEmit && npx eslint app/(crm)/productivity components/lead-finder lib/lead-finder lib/actions/lead-finder.ts`). Expected: clean.

### Task 8: AI (MCP) tools and approvals

**Files:** modify `lib/mcp/lead-finder.ts`, `lib/mcp/approvals.ts`, and the `lib/mcp/server.ts` instructions line.

**Tools added, calling the Task 4 functions:**
- `add_found_lead`, `update_found_lead`, `set_found_lead_contacts`, `move_found_lead`, `set_found_lead_score`, `save_found_lead_message`, `add_found_lead_note`
- `judge_found_lead`, `draft_found_lead`
- `delete_found_lead`

**Other tool changes:**
- `list_found_leads` takes `status`, `filters`, `sort` and `page`, and returns rows plus the guide.
- `list_judged_leads` → alias of `list_found_leads`.
- `approve_found_lead` takes the current saved draft (no subject or body inputs needed).

**Approvals:**
- Remove the `approve_found_lead` rule.
- Add `delete_found_lead`: "Delete <name> from the lead finder. A later search may find it again".
- Add `move_found_lead`: held only when `to === "never"`, with the Never contact title.

- [ ] **Step 1: Implement**, then type-check.

### Task 9: Docs and verification

- [ ] **Step 1: Update `CONTEXT.md`'s lead finder and MCP sections** to cover statuses, manual control, and which tools wait for approval.
- [ ] **Step 2: Run the checks.** Run `npm test && npx tsc --noEmit && npm run lint`. Expected: all pass.
- [ ] **Step 3: Check the page in the browser** with the dev server, if a database and `.env` are available. Otherwise say exactly what wasn't verified.
- [ ] **Step 4: Commit** on the branch `feat/lead-finder-redesign`.
