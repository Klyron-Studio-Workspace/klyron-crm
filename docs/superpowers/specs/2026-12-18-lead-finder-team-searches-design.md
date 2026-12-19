# Lead finder: per-person searches and lead ownership

Date: 2026-12-18. Builds on `2026-12-18-lead-finder-redesign-design.md`.

## Why

Today the lead finder holds one background job for the whole team, in memory (`lib/lead-finder/jobs.ts`). While anyone's job runs, everyone else's buttons are greyed out; a job stops after 20 shops; a restart loses it. Found leads have no owner, so there is no "my work".

Goal: each team member runs their own search, which keeps going until the city is used up, side by side with colleagues' searches, without two searches touching the same shop, without duplicates, and without losing a lead. Each lead belongs to one person; the team can look.

## Decisions (agreed with the user)

1. Leads belong to the person whose search found them (or who added them); the team can look.
2. One running or paused search per person at a time.
3. Leads can be claimed ("Take it") when unassigned, and handed over ("Give to…").
4. A colleague's lead is look-only. Owner and Admin roles can work every lead.
5. Searches are stored in the database and run inside the app process (no new PM2 process).

## 1. Ownership

### Who owns a lead

| How the lead arrived | Owner |
|---|---|
| Found by a Find shops search | The person who started the search |
| Found by a Search Reddit search | The person who started the search |
| Added by hand (page or MCP) | The person who added it (`addedById`) |
| Existing before this change, added by hand | `addedById` |
| Existing before this change, anything else | None ("Unassigned") |
| Owner's account deleted | None ("Unassigned") |

### Rules (`lib/lead-finder/owners.ts`, pure, unit-tested)

- `canWork(user, lead)`: true when `lead.ownerId === user.id`, or `user.role` is OWNER or ADMIN. Also requires the existing `leads` WRITE permission.
- `canTake(user, lead)`: true when `lead.ownerId` is null and the user may write leads.
- `canGive(user, lead, to)`: the giver can work the lead (its owner, or Owner/Admin), and `to` is an active team member (OWNER, ADMIN or MEMBER; never CLIENT).
- Refusals use plain words: "This is Kaarim's lead. Ask them to hand it over.", "Only team members can receive a lead."

Every action in `lib/lead-finder/manage.ts` (edit, contacts, move, score, message, note, judge, draft, delete, send, never contact) calls `canWork` first. Reading is unchanged: anyone with `leads` READ sees every lead.

### What stays team-wide

The 10-emails-per-24-hours limit, the do-not-contact list (Never contact blocks a lead for everyone), the 90-day purge, and the country email rules.

### History

Taking and handing over are logged with `logEvent` (`lead_finder.take`, `lead_finder.give`, metadata `{ from, to }`) and appear in the panel's history: "Kaarim took this lead", "Studio Owner gave this lead to Kaarim".

## 2. Searches

### Kinds

| Kind | What it does | Ends when |
|---|---|---|
| `shops` | For one city: get the shop list if needed, then repeat (claim 20 unchecked shops → check them → AI judges them and drafts for good ones) | No unclaimed unchecked shops are left in that city |
| `reddit` | Runs the Reddit queries once; new posts are owned by the starter | All queries ran |
| `judge` | Judges the starter's own New leads the AI hasn't seen, 20 at a time | None left |

"Judge all new" in the Find leads dialog becomes "Judge my new leads".

### One per person

Starting a search refuses when the person already has a search in state RUNNING or PAUSED: "You have a search running: Karachi. Stop it first." The check and the insert run in one transaction. Owner and Admin can stop anyone's search; anyone can stop their own.

### Claiming shops

`ScoutLead.claimedBy` holds the id of the search working on the shop. A search claims its next shops with one conditional update: set `claimedBy = <search id>` on up to 20 rows where `kind = SHOP, stage = FOUND, area = <city>, claimedBy IS NULL`, then reads back the rows it claimed. Two searches in the same city therefore split the shops. Checking a shop sets its owner to the search's owner and clears `claimedBy`.

Duplicates stay impossible: `sourceKey` (map record id or post link) is unique, as today.

### Getting the city's shop list

The list is downloaded only when the city has no FOUND shops left (never fetched, or used up), at most once per search. A per-city lock in memory (the app is one process) makes a second search of the same city wait for the first download instead of downloading again.

### Pausing and failing

- Daily AI allowance used up (Groq "tokens per day" / "requests per day"): every affected search goes to PAUSED, `retryAt` = now + 1 hour, message "Paused: today's AI allowance is used up. Carries on by itself in an hour."
- Too many AI calls at once: a shared limiter allows 2 AI calls at a time across all searches; a per-minute rate error waits and retries the same lead (up to 3 tries).
- Web search failing: the search goes to PAUSED for 30 minutes. After 3 failures in a row it goes to FAILED with the reason in its log.
- Any other error: FAILED, reason in the log, claims released.

A scheduler tick (every minute, `lib/scheduler.ts`) resumes PAUSED searches whose `retryAt` has passed.

### Stopping and restarts

- Stop: state STOPPED, the running step is aborted, the search's claims are released (`claimedBy` cleared).
- Server start (`instrumentation.ts`, after the scheduler starts): release every claim whose search isn't RUNNING or PAUSED, then resume every RUNNING search. A shop half-checked when the server stopped is released and checked again; its saved pages are replaced, not doubled.

### Visible state

Each search keeps `doing` (one line), `counts` (JSON: checked, judged, good, posts…), and the last 200 log lines. The page shows a bar listing every RUNNING or PAUSED search ("You: Karachi, 120 checked, 18 good · Kaarim: London, 40 checked, 3 good"), with Stop on your own (and on all of them for Owner/Admin), and the full log of your own latest search under Details. Finished, stopped or failed searches show once in your own bar until you start another.

## 3. Changes

### Database (one migration)

- New `ScoutSearch` (`scout_search`): `id`, `ownerId` (FK user), `kind` (SHOPS, REDDIT, JUDGE), `area` (nullable), `state` (RUNNING, PAUSED, DONE, STOPPED, FAILED), `doing`, `counts` (JSON), `log` (JSON), `failures` (Int), `retryAt` (nullable), `startedAt`, `endedAt` (nullable). Indexes `[ownerId, state]`, `[state, retryAt]`.
- `ScoutLead`: `ownerId` (nullable FK user, `onDelete: SetNull`), `claimedBy` (nullable, VarChar 30). Indexes `[ownerId, stage]`, `[claimedBy]`, `[area, stage, claimedBy]`.
- Data: `ownerId = addedById` where `addedById` is set; everything else stays null.

### Code

- `lib/lead-finder/searches.ts` (new): `startSearch(user, kind, area?)`, `stopSearch(user, id)`, `activeSearches()`, `latestSearchOf(userId)`, the run loop, claiming, pausing, `resumeSearches()` for start-up and the scheduler. Replaces the single slot and `startJob`/`stopJob`/`currentJob` in `jobs.ts`.
- `lib/lead-finder/jobs.ts`: keeps the steps (`findShops`, `checkShops`, `judge`, `searchReddit`), changed to take a search and work only on its claimed shops, its owner's leads, and to write counts and log to the search row.
- `lib/lead-finder/owners.ts` (new, pure): the rules above.
- `lib/lead-finder/manage.ts`: every action checks `canWork`; new `takeLead(actor, id)` and `giveLead(actor, id, toUserId)`; `bulk` reports skipped leads ("Moved 3. 2 belong to someone else.").
- `lib/lead-finder/filters.ts`: an owner scope `mine | all | unassigned` (default `mine`) and an `owner` filter (a user id) used by the page, the tab counts, the export and MCP.
- Page: My leads / Everyone / Unassigned switch; Owner column and filter when viewing Everyone; "To do" counts only your leads; the panel shows the owner, **Take it** / **Give to…**, and is read-only when `canWork` is false; the running-searches bar; the Find leads dialog shows your search instead of a team-wide lock.
- MCP (`lib/mcp/lead-finder.ts`): `run_lead_search` starts or stops the caller's search (Owner/Admin may stop others' by id); new `take_found_lead`, `give_found_lead`; `list_found_leads` takes `owner: me | all | unassigned | <user id>` (default `me`). Every tool inherits `canWork` through `manage.ts`. Approval rules unchanged.
- `CONTEXT.md`: lead finder section updated.

## Errors a person may meet

| Situation | What they see |
|---|---|
| Start a second search | "You have a search running: Karachi. Stop it first." |
| Edit a colleague's lead | Read-only panel; "This is Kaarim's lead." with no controls |
| Two people press Take it together | One wins; the other sees "Kaarim took this lead just now." |
| Give to a client account | "Only team members can receive a lead." |
| City used up | Search finishes: "Karachi used up. 340 checked, 58 worth contacting." |
| AI allowance gone | Search paused, carries on in an hour |

## Testing

- Unit (`owners.test.ts`): own lead, colleague's lead, unassigned, Owner, Admin, Member, Client, giving to a client, giving someone else's lead.
- Unit: one-search-per-person decision and pause/retry timing (pure helpers in `searches.ts` split out for testing).
- Database test (local MariaDB): two searches claim from the same city's 50 test shops concurrently; every shop is claimed by exactly one, ends owned by exactly one person, and none is created twice.
- Restart test: stop the dev server mid-search, start it, the search carries on; no shop lost or checked twice.
- Browser, two accounts: searches side by side, Take it, Give to, read-only panel, Stop, Owner/Admin override.

## Not in this round

Turning found leads into `/leads` pipeline leads; follow-ups and a "replied" status; editing cities, types, searches and pitch in the app.
