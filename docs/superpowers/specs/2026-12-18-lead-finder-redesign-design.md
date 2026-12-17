# Lead finder redesign: full control for people and AI

Date: 2026-12-18
Status: Design agreed in chat, waiting for review of this written spec
Area: Productivity → Lead finder (`/productivity/lead-finder`)

## 1. Why

Today the lead finder can mostly be driven only by the AI (the Groq background jobs, or Claude over MCP). A non-technical person can't tell what to do next and can't do the work themselves:

- **Waiting leads:** the page only says "This hasn't been judged yet". There's no way to approve, reject or write a message.
- **Unchecked shops:** they show only under All leads, and nothing can be done to them.
- **AI-skipped leads:** they can't be brought back. Only people's rejections have "Put back".
- **Lead details:** names, emails, phones and addresses can't be edited, and leads have no notes.
- **Adding by hand:** a business found by hand can't be added. Only posts can.
- **Running the AI:** it can't be asked to judge or draft just one lead, only batches.
- **Lists:** there are seven of them, with no "next step" guidance.
- **Bulk actions:** there are none.

## 2. Goal and success criteria

The page works fully by hand. The AI is optional, and it can do the same things a person can, through the same functions and checks.

Done means:

1. A person can add, edit, judge, score, write the message for, approve, send, move and delete any lead without using the AI.
2. Every lead is in exactly one of six statuses, and the page always says what to do next.
3. Several leads can be moved, judged, exported or deleted at once.
4. The AI (MCP) can do every action in point 1 itself. Sending, Never contact and Delete wait for a person's click on `/approvals`.
5. Today's safety rules still hold: the country email rules, the do-not-contact list, 10 emails per 24 hours for the team, an email never sent twice, and personal details cleaned up after 90 days.

Out of scope here, kept for later (agreed with the user):

- Turning found leads into pipeline leads in `/leads`.
- Follow-up sequences and a "replied" status.
- Editable cities, shop types, Reddit searches and pitch.
- More than one job at a time, and jobs that survive a restart.

## 3. Statuses

| Status | Meaning | Stored as |
|---|---|---|
| New | Found, not judged yet | `FOUND` or `CHECKED` |
| To review | Judged; a person decides | `ASSESSED` |
| Approved | Message ready to send | `APPROVED` |
| Sent | Contacted | `CONTACTED` |
| Not a fit | Ruled out, can come back | `REJECTED` |
| Never contact | Blocked for good | `NEVER` (new enum value) |

`EXPIRED` leads (personal details already deleted) stay hidden, as now.

**The AI's opinion is a label, not a list.** `verdict` and the AI's score stay on the lead and show as a badge, such as "AI: contact · 72", "AI: unsure" or "AI: skip". When the AI judges a lead:

- `contact` with a score of `GOOD_SCORE` (50) or more goes to **To review**.
- `unsure` goes to **To review**.
- `skip`, or `contact` with a lower score, goes to **Not a fit**, with `rejectReason` = `AI: <short reason>`.

**Moves.** Any status can move to any other, through the panel's Status dropdown or the bulk bar, subject to these rules (kept in one pure function, `canMove(lead, to)`, so they can be tested):

- **To Approved:** shops need a subject and a body. `blockReason()` must be null, meaning the country rules and the do-not-contact list allow it. Posts need a body.
- **To Sent:** this is "mark as sent by hand". It doesn't send anything.
- **Away from Sent:** allowed only when `sentAt` is null. An email the CRM really sent can't be taken back.
- **To Never contact:** asks the person to confirm, and blocks every email, phone, domain and post author held for the lead (today's `neverContact()`). It's permanent: no move out of `NEVER`.
- **To New:** clears the judgement (verdict, levels, score, evidence, AI reason). It keeps the person's notes, contacts and message.
- **To To review** from New, without any judgement: allowed. The lead shows "Not scored yet".

Every move is guarded by the stage the person saw (`updateMany` where `stage` = the old value), so two people can't make conflicting moves.

### Migration of existing data

- `REJECTED` with `rejectReason = "Never contact"` → `NEVER`.
- `ASSESSED` with verdict `SKIP` → `REJECTED`, with `rejectReason = "AI: skipped"`.
- `ASSESSED` with verdict `CONTACT` and a score under 50 → `REJECTED`, with `rejectReason = "AI: low score"`.
- `ASSESSED` with verdict `UNSURE`, and `CONTACT` with a score of 50 or more, stay in To review.

## 4. Data changes (one Prisma migration)

`ScoutStage`: add `NEVER`.

`ScoutLead` gets:

- `notes`: `Text?`. Free notes from people (and the AI).
- `myScore`: `Int?`, 0 to 100. A person's score; when set, it is what the table shows and sorts by. The AI's `score` stays for its badge.
- `myReason`: `VarChar(500)?`. A person's reason for their score.
- `scoredById`: `String?`. Who set `myScore`.
- `sendToId`: `String?`. The `ScoutContact` the email goes to. Null means today's rule: the business's own-domain email first.
- `addedById`: `String?`. Set for leads added by hand.
- `updatedAt`: `DateTime @updatedAt`.
- An index on `[stage, foundAt]` for the default table order.

The table's displayed score is `myScore ?? score`. Filtering and sorting by score use the same value, through one helper in `filters.ts`.

**Leads added by hand** use `kind` `SHOP` (business) or `POST`, with `source` = `Added by <name>`. Their `sourceKey` is a hash of a new random ID, so two people can each add the same business, but the add form warns when an email or phone is already held by another lead (today's duplicate check). `country` comes from the chosen place, or a country picker. Countries other than PK, GB and US are allowed, and `emailRule()` keeps email blocked for them.

**History** comes from the existing `event` table (entity `scout_lead`). These events need adding: found by a search (one per job, with counts, not one per lead), judged by AI, draft by AI, edited (with the field names, not the values), contacts changed, moved (from → to), note added, score set, deleted.

## 5. Code layout

Today `lib/lead-finder/leads.ts` (240 lines) mixes everything. It splits into:

- `lib/lead-finder/status.ts`: the status table, `statusOf()`, `canMove()` and the AI filing rule. Pure functions, unit tested.
- `lib/lead-finder/manage.ts`: `addLead`, `updateDetails`, `setContacts`, `moveLead`, `setMyScore`, `saveMessage`, `addNote`, `deleteLead`. Each takes the acting user, checks, writes and logs.
- `lib/lead-finder/leads.ts`: keeps reading, judging storage, the block list, sending and the 90-day cleanup.
- `lib/lead-finder/judge.ts`: gains `draftLead(id)` (draft only), alongside today's `judgeLead`.

Server actions (`lib/actions/lead-finder.ts`), the bulk bar and the MCP tools (`lib/mcp/lead-finder.ts`) call only these functions. Bulk actions loop over the chosen IDs and return per-lead results.

`filters.ts` changes from seven views to the six statuses plus All, and adds the filters AI says (contact / unsure / skip / not judged), Source (map / Reddit / by hand), sorting (score, name, found date) and paging (50 per page). The Excel export keeps using the same filters.

## 6. The page

Built from the app's existing shadcn components (`Table`, `Sheet`, `Dialog`, `Select`, `Badge`, plus a shadcn `Checkbox` added from the Base UI package already installed, so there's no new dependency), in the existing visual style.

**Top**

- Header: "Lead finder", with **Add lead** and **Find leads** buttons.
- A next-step line, such as "4 to review · 2 approved, ready to send (6 of 10 sends left today) · 31 new". Each part links to its tab.
- While a job runs: a slim progress bar with what it's doing, its counts and a Stop button. It refreshes every 3 seconds, as `AutoRefresh` does now.

**Tabs and filters**

- Tabs: All, New, To review, Approved, Sent, Not a fit, Never contact, each with a count.
- Filters: search, Place, Type, Score, AI says, Source. Clear. Export to Excel.
- All of these live in the page address, as now.

**Table**

- Columns: tick box, Name (with the type under it), Place, Email (address or "none"), Score ("set by you" mark when `myScore`), AI label, Found, and Status on the All tab only.
- Click Score, Name or Found to sort. 50 per page, with page links.
- A tick box in the header selects the page.
- When rows are ticked, a bulk bar shows: **Move to…**, **Judge with AI**, **Export selected**, **Delete** (with a confirm). The result is shown as "Moved 8. 2 couldn't move: no email."
- Sending and Never contact are not bulk actions.
- On narrow screens, rows become cards.

**Side panel** (`Sheet` from the right; full screen on phones)

- Opened by `?lead=<id>` in the address, so it can be linked and survives reloads.
- Header: name, Status dropdown, score, ‹ › to step through the current page, and close.
- Sections, in order:
  1. **Next step:** one sentence for the lead's status and state. Examples: New: "Judge it yourself or with AI, or move it to Not a fit." To review with a draft: "Check the message, then Approve." Approved shop: "Send it, or open it in your mail program." Blocked: the block reason.
  2. **Details:** name, type, address, place/country, website, social link. Posts: link, author, posted date, text. Edited in place, saved per field.
  3. **Contacts:** emails and phones; add, remove, and pick the one to send to. Blocked values can't be added.
  4. **Message:** subject (shops) and body, with the character count, a footer preview, then **Save**, **Approve**, and **Send** for approved shops (today's confirm step). Also Open in my mail program, and Copy reply for posts.
  5. **Score:** your score (0 to 100) and reason. Under it, the AI's verdict, reasons, quotes and the need/fit/proof/reachable bars.
  6. **Notes and history:** an add-note box, and the timeline from the event log.
  7. **AI** (small, secondary buttons): **Judge with AI** and **Write draft with AI**. They run for this lead only, take a few seconds, show a spinner, and don't use the job slot. They're disabled without `GROQ_API_KEY`, with a note saying so.

**Add lead dialog**

- Two tabs:
  - **Business:** name, type, email, phone, website, address, place.
  - **Post:** today's paste form.
- A "Judge with AI after adding" tick box (on when the AI is set up).
- Saves to New, then opens the new lead in the panel.

**Find leads dialog**

Today's "Get leads" tools, renamed in plain words, each saying roughly how long it takes:

- "Find shops in a city" (city picker).
- "Search Reddit for people hiring".
- "Judge all new leads with AI".

"Paste a post" becomes the Post tab of Add lead. "Sender details" becomes a small link in the page header, and it also appears in the message section whenever something needed for sending is missing.

## 7. AI (MCP) tools

All tools use the same functions as the page and are logged with `via: mcp`.

**New tools, which run directly:**

- `add_found_lead`
- `update_found_lead`
- `set_found_lead_contacts`
- `move_found_lead`
- `set_found_lead_score`
- `save_found_lead_message`
- `add_found_lead_note`
- `judge_found_lead` (one lead, in the CRM)
- `draft_found_lead`
- `list_found_leads`, extended: it takes the table's status, filters, sort and page, and keeps returning the review guide.

**Changed tool:**

- `approve_found_lead` now runs directly. Remove it from the approval rules in `lib/mcp/approvals.ts`. `move_found_lead` to Approved runs directly too.

**Still wait for a person on `/approvals`:**

- `email_found_lead`
- `never_contact_found_lead`
- `delete_found_lead` (new). It follows the app-wide rule that AI deletions wait for a person.
- `move_found_lead` with `to: "never"` turns into a `never_contact_found_lead` request instead of acting.

**Kept:**

- `read_found_lead`, `save_found_lead_assessment`, `save_found_lead_draft`, `list_judged_leads` (now an alias of `list_found_leads`), `undo_found_lead` (same behaviour as today), `mark_found_lead_contacted`, `add_found_post`, `run_lead_search`.

Update `CONTEXT.md`'s lead finder and MCP sections to match.

## 8. Errors and edge cases

- **Conflicts:** a move or save on a lead whose stage changed since it was opened returns "This lead changed since you opened it", and the panel reloads that lead.
- **Saving:** each field saves on its own. A failed field shows its error inline and keeps the typed value.
- **Bulk actions:** a failure on one lead doesn't stop the others; results are listed per reason.
- **Deleting** removes the lead, its contacts and pages. It can be found again by a later search. The confirm says so and suggests Never contact if they never want it back.
- **Judging by AI fails** (no key, out of daily allowance, the AI's quotes don't check out): the panel shows the reason, and the lead stays where it was.
- **Sending:** today's claim-first and release-on-failure logic, and the 10-a-day limit, are unchanged.

## 9. Testing

- **Unit tests** (`node --test`, next to `rules.test.ts`): `status.ts`, covering the status of every stage and verdict combination, every `canMove` rule and the AI filing rule. Plus the migration mapping as a pure function. Add them to `npm test`.
- **Browser check** with the dev server and MySQL running:
  - Add a business and a post by hand.
  - Edit details and contacts.
  - Move through every status, including the blocked moves.
  - Use the bulk move and delete.
  - Judge and draft one lead with AI.
  - Approve, then send to a test address.
  - Never contact.
  - Check the export matches the table.
  - Check the phone layout.
- **MCP check:** call each new tool, and confirm that send, never contact and delete create approval requests.
