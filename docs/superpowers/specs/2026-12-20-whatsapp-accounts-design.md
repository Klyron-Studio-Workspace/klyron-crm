# WhatsApp: personal and company accounts

Date: 2026-12-20
Status: Approved by the user on 2026-12-20
Area: Chat → WhatsApp (`/chat/whatsapp`), Settings → WhatsApp (`/settings/whatsapp`)

## 1. Why

The CRM can hold one WhatsApp login for the whole company. While testing, a second Owner (the CRM manager) clicked Unlink and scanned his own phone. That:

- logged the first Owner's phone out (there is one login folder, `storage/whatsapp-auth`, and one connection in `lib/whatsapp/client.ts`);
- put the manager's chats on the first Owner's screen (all chats sit in one `wa_chat` table with no owner, and every Owner sees all of it).

That is a privacy problem. The goal: every team member can link their own WhatsApp, which only they see, and the team shares one company WhatsApp.

## 2. Goals, non-goals, anti-goals

Goals:

1. Each team member (OWNER, ADMIN or MEMBER; never CLIENT) can link one personal WhatsApp. Only that person sees its chats, messages, media and unread counts, and only they can send from it.
2. One company WhatsApp. Everyone on the team can read and reply from it. Only Owners and Admins can link or unlink it.
3. Each message sent from the company number records which team member sent it, and the thread shows it ("Sent by Asim").
4. Linking or unlinking one account never touches another account's connection or data.
5. In Chat → WhatsApp, a person switches between "Company" and "Personal" (only the ones that are linked and that they may use). The choice is remembered per person.
6. All existing WhatsApp features keep working per account: text, voice notes, edit and delete within 15 minutes, read receipts, media download, live updates, AI summary and reply drafts, the AI assistant's WhatsApp tools, Claude (MCP) sends through `/approvals`, and the lead insights that read a lead's WhatsApp chat.

Non-goals (kept for later):

- More than one personal account per person, or more than one company account.
- The official WhatsApp Business service from Meta.
- Moving each connection into its own server process (approach B). The code keeps connections behind one module so this can be done later without UI changes.
- Fine-grained company access (choosing who may see it). Everyone on the team may.

Anti-goals (a failure even if it "works"):

- Anyone other than the owner seeing a personal account's chats, messages, files, unread counts, notifications or connection state, by page, server action, media URL, realtime event, AI tool, MCP tool or lead insight. **This is the whole point.**
- An Owner or Admin role granting access to someone else's personal WhatsApp. Roles do not override personal privacy.
- A shared login folder or shared global connection, which is the cause of today's problem.

## 3. Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Several Baileys connections inside the app process, one per linked account, in a `Map` keyed by account id. Every chat and message carries an `accountId`. | Simple and close to today's code. All connections share one process; fine for a small team, needs rethinking past roughly 15 phones. |
| B | A separate worker process per account, talking to the app. | Crash isolation, but much more to run on a VPS shared with MEPF Suite. Only worth it for a large team. |
| C | Meta's WhatsApp Business service for the company number. | Official, but needs business verification, charges per conversation, can't sync the company phone's chats, and personal phones would still need A. |

The user picked A.

## 4. Data model (one Prisma migration)

New enum `WaAccountKind { COMPANY PERSONAL }`.

New model `WaAccount`:

| Field | Notes |
|---|---|
| `id` | cuid |
| `kind` | `WaAccountKind` |
| `userId` | owner for PERSONAL; null for COMPANY. FK to `User`, `onDelete: Cascade` (deleting a user deletes their personal WhatsApp data and login). |
| `phone` | the linked number, "+92…", set when connected; null before |
| `createdAt`, `linkedAt` | |

Constraints: `@@unique([userId])` (one personal per person; MySQL allows many nulls), and at most one COMPANY row, enforced in code with a fixed id `"company"` for the company account.

`WaChat`:

- New `accountId` (FK to `WaAccount`, `onDelete: Cascade`).
- Primary key changes from `jid` to `id` (cuid), with `@@unique([accountId, jid])`. The same contact can be in the company chats and in someone's personal chats.
- Indexes become `[accountId, lastMessageAt]` and `[accountId, phone]`.

`WaMessage`:

- `chatJid` is replaced by `chatId` (FK to `WaChat.id`, cascade). Unique `[chatId, waId]`, index `[chatId, sentAt]`.
- New `sentById` (FK to `User`, `onDelete: SetNull`): the team member who sent it from the CRM. Null for messages sent from the phone or received.

`StoredFile.whatsapp` (Boolean) gains a companion `waAccountId` (nullable FK, cascade) so file access can check the account.

### Existing data

The current rows mix two people's phones and nothing records which is which. The migration **deletes all rows in `wa_message` and `wa_chat`, the WhatsApp `StoredFile` rows and their files on disk, and the old login folder `storage/whatsapp-auth`**. Each person links again and WhatsApp re-sends recent history. (Confirmed by the user on 2026-12-20.) The file and folder deletion runs in a one-off script called by the deploy, since SQL can't delete files.

## 5. Connections (`lib/whatsapp/client.ts`)

- `globalThis.whatsapp` becomes `globalThis.whatsappAccounts: Map<accountId, Runtime>`. Each `Runtime` is today's object (socket, state, stopped, retries, queue) plus `accountId`.
- Login folder per account: `${WHATSAPP_AUTH_DIR}/${accountId}/`. Nothing is ever written to the parent folder.
- Every exported function takes `accountId`: `startWhatsApp(id)`, `stopWhatsApp(id, { logout })`, `getSocket(id)`, `getWaState(id)`, `flushWhatsApp(id)`, `downloadMedia(id, raw)`.
- On startup (`instrumentation.ts`), start every `WaAccount` whose login folder has `creds.json`, staggered by a couple of seconds to avoid a burst.
- When a phone unlinks the CRM from its side (`loggedOut`), only that account's folder is deleted and only that account's state is published.
- `connection === "open"` stores the number in `WaAccount.phone`. **If the same number is already linked on another account, refuse:** log out the new connection, delete its folder, and show "This number is already linked as <Company / Asim's personal>." That prevents one phone being silently mirrored into two places.
- Socket events pass `accountId` into every store call.

## 6. Storage and reads (`lib/whatsapp/store.ts`)

- All writes take `accountId` and resolve chats by `(accountId, jid)`.
- All reads take an `accountId` the caller has already checked: `listChats(accountId, q)`, `getMessagesPage(chatId, before)`, `chatTranscript(chatId)`. Chat lookups by id always also filter by the accessible account.
- `publishToOwners` becomes `publishToAccount(accountId, event)`: the PERSONAL owner only, or every active team member for COMPANY. Events gain `accountId` so the open page ignores events for another account.
- `findChatByPhone(phone, accountIds)` searches only the given accounts.

## 7. Access rules (`lib/whatsapp/access.ts`, pure, unit-tested)

- `canUseAccount(user, account)`: team user (not CLIENT) and (`account.kind === COMPANY` or `account.userId === user.id`). No role exception for personal accounts.
- `canManageAccount(user, account)`: COMPANY → OWNER or ADMIN; PERSONAL → `account.userId === user.id`.
- `accessibleAccountIds(user)`: the company account (if any) plus the user's own personal account.

Every server action, the media route, file access (`lib/files/access.ts`), AI tools, MCP tools and approvals go through these. Server actions receive an account id or a chat id and re-check; they never trust a client-supplied account for a chat (the chat's own `accountId` is used).

## 8. Screens

**Settings → WhatsApp**: two cards.

```
┌ Company WhatsApp ───────────────────┐  ┌ Your personal WhatsApp ──────────┐
│ Connected · +92 300 1234567         │  │ Not linked                        │
│ Everyone on the team can use it.    │  │ Only you can see these chats.     │
│ [Unlink]   (Owners/Admins only)     │  │ [Link with QR code]               │
└─────────────────────────────────────┘  └───────────────────────────────────┘
AI access to WhatsApp  [on/off]   (Owners only, as today)
```

The page opens for every team member (today it's Owner only). Members see the company card read-only.

**Chat → WhatsApp**: a switch above the chat list, `Company | Personal`, showing only linked accounts the person can use. The selected account is part of the URL (`/chat/whatsapp?account=company`, chat pages `/chat/whatsapp/<chatId>`), and the last choice is saved in a cookie. When neither is linked, the page points to Settings. Company threads show "Sent by <name>" under messages sent from the CRM by a team member.

The Team chat ↔ WhatsApp switch (`chat-source-switch.tsx`) shows for every team member who can use at least one account.

## 9. AI, Claude and lead insights

- `whatsappAiContext` stays one org-wide switch (Owners only).
- AI assistant tools (`lib/ai/tools.ts`) become available to every team user when the switch is on, limited to `accessibleAccountIds(user)`. `whatsapp_search_chats` returns `account` ("company" / "personal") with each chat; send tools take a chat id, whose account is checked.
- MCP approvals (`whatsapp_send`, `whatsapp_send_voice`) name the account in the title ("Send a message to Ali on company WhatsApp") and re-check access when approved.
- Lead insights (`whatsappContextFor`) only read chats from accounts the person asking may use. A chat on someone else's personal phone never feeds another person's insight.

Lead insights are not stored: `generateLeadInsights` runs for each request (`lib/actions/leads.ts`) and returns to the asker only. So it takes the asking user and passes their `accessibleAccountIds` to `whatsappContextFor`.

## 10. Unlinking, deactivation and pending approvals

- **Unlink keeps the history.** Unlinking (from the CRM or the phone) logs out and deletes the login folder, but keeps the `WaAccount` row, chats, messages and files. Re-linking the **same** number continues where it left off. Linking a **different** number to that account first deletes the account's old chats, messages and files, so the previous phone's history is never shown under a new number. (This also means an Owner or Admin can't wipe the team's company history by pressing Unlink alone.)
- **Deactivated, or changed to CLIENT:** the person's personal connection is stopped and its login folder deleted (no phone keeps syncing for someone who's gone). Their chats stay in the database but nobody can open them. Deleting the user removes everything (cascade). Reactivating lets them link again.
- **Pending `/approvals` for WhatsApp sends** made before the migration are marked expired.

## 11. Audit

`whatsapp.link`, `whatsapp.unlink` gain `metadata: { account: "company" | "personal" }`. Sending from the company account is already recorded per message by `sentById`.

## 12. Testing

- Unit tests for `access.ts` (personal vs company, roles, clients).
- A script like `scripts/test-search-claims.ts` that makes two accounts and checks that store reads for one never return the other's chats, and that the same `jid` can exist in both.
- Manual check with two phones before deploy: link company, link personal on two users, confirm each sees only their own, unlink one and confirm the others stay connected.

## 13. Left to the builder

File layout inside `lib/whatsapp/`, exact copy, the stagger delay, and the order of migration steps.
