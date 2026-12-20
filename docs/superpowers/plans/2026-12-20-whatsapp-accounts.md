# WhatsApp personal and company accounts: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every team member can link a private personal WhatsApp, and the whole team shares one company WhatsApp, with no data crossing between accounts.

**Architecture:** One Baileys socket per `WaAccount` in a `Map` on `globalThis`, each with its own login folder. Every `WaChat` row belongs to an account. Every read, write, realtime event and access check is scoped by account through one pure rules module, `lib/whatsapp/access.ts`.

**Tech Stack:** Next.js (read `node_modules/next/dist/docs/` before touching routes, per AGENTS.md), Prisma 7 on MySQL, Baileys, `node --test` with `--experimental-strip-types`.

**Spec:** `docs/superpowers/specs/2026-12-20-whatsapp-accounts-design.md`

## Global Constraints

- A personal account is visible only to `account.userId`. No role (OWNER or ADMIN) overrides this.
- The company account has the fixed id `"company"`. Every active team user (OWNER, ADMIN or MEMBER) may use it. Only OWNER or ADMIN may link or unlink it.
- CLIENT users never see any WhatsApp.
- The login folder is `${WHATSAPP_AUTH_DIR || "storage/whatsapp-auth"}/<accountId>/`. Nothing is written to the parent folder.
- A number already linked on another account is refused, with the message: `This number is already linked as <Company WhatsApp | <name>'s personal WhatsApp>.`
- Existing WhatsApp data is deleted when this ships (confirmed by the user).
- `whatsappAiContext` stays one org-wide switch that only Owners can change.
- Copy is plain and short, in the style of the existing pages.

## Review Focus

1. **A chat id from another account, typed into a URL or passed to an action** (`/chat/whatsapp/<id>`, `sendWhatsApp`, the media route). Expect a 404 or "Chat not found". Tests go in Task 4 (`isolation`) and Task 5.
2. **The same contact in the company chats and in a personal account.** Expect two separate chats with separate unread counts. Test in Task 4.
3. **A realtime event for account X arriving in a tab that is showing account Y.** Expect it to be ignored. Handled in Task 7, where events carry `accountId`.
4. **Linking a phone that is already linked on another account.** Expect a refusal, and the other account stays connected. Task 3.
5. **A member deactivated while their phone is linked.** Expect the socket stopped and the folder deleted. Task 9.

---

### Task 1: Access rules

**Files:** Create `lib/whatsapp/access.ts`, `lib/whatsapp/access.test.ts`. Modify `package.json` (add the test file to the `test` script).

**Interfaces:** Produces:

```ts
export type WaPerson = { id: string; role: "OWNER" | "ADMIN" | "MEMBER" | "CLIENT"; status?: "ACTIVE" | string }
export type WaAccountRef = { id: string; kind: "COMPANY" | "PERSONAL"; userId: string | null }
export const COMPANY_ACCOUNT_ID = "company"
export function canUseAccount(user: WaPerson, account: WaAccountRef): boolean
export function canManageAccount(user: WaPerson, account: WaAccountRef): boolean
export function accountLabel(account: WaAccountRef & { ownerName?: string | null }): string // "Company WhatsApp" | "Asim's personal WhatsApp"
```

The file must import nothing that needs a server, so the tests can run under node.

- [ ] **Step 1: Write the failing tests.**
  - `"company is for the whole team"`: OWNER, ADMIN and MEMBER can use it; CLIENT cannot. A user whose `status` is not `ACTIVE` cannot.
  - `"personal is only for its owner"`: `canUseAccount({id:"o",role:"OWNER"}, {kind:"PERSONAL",userId:"m"}) === false`. The ADMIN case is also false. The owner case is true.
  - `"managing"`: company → true for OWNER and ADMIN, false for MEMBER. Personal → true only for its own user, so an OWNER managing someone else's personal account is false.
- [ ] **Step 2:** `npm test` fails because the module is missing.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` passes.
- [ ] **Step 5:** Commit `feat(whatsapp): access rules for company and personal accounts`.

### Task 2: Schema, migration and wiping the old data

**Files:** Modify `prisma/schema.prisma`. Create `prisma/migrations/20261220120000_whatsapp_accounts/migration.sql` and `scripts/whatsapp-reset.mjs`. Modify `deploy/deploy-vps.ps1` (run the reset once, after `db:deploy`).

**Interfaces:** Produces the Prisma models `WaAccount`, the changed `WaChat` and `WaMessage`, and `StoredFile.waAccountId`, exactly as the spec's §4 describes.

- `WaAccount` has `id`, `kind WaAccountKind`, `userId String? @unique` (FK to User, cascade), `phone String? @db.VarChar(32)`, `createdAt`, `linkedAt DateTime?`, and relations `chats` and `files`.
- `WaChat` has `id String @id @default(cuid())`, `accountId` (FK, cascade), `jid`, the old fields, `@@unique([accountId, jid])`, `@@index([accountId, lastMessageAt])` and `@@index([accountId, phone])`.
- `WaMessage` replaces `chatJid` with `chatId` (FK to `WaChat.id`, cascade) and adds `sentById String?` (FK to User, SetNull). It keeps `@@unique([chatId, waId])` and `@@index([chatId, sentAt])`.

- [ ] **Step 1:** Edit the schema, then generate the SQL with `npx prisma migrate dev --create-only --name whatsapp_accounts` against the local XAMPP database.
- [ ] **Step 2:** Hand-edit the SQL so it starts with: `DELETE FROM wa_message; DELETE FROM wa_chat; DELETE FROM stored_file WHERE whatsapp = 1; UPDATE mcp_request SET status='DECLINED', decidedAt=NOW(), result='Expired: WhatsApp moved to per-person accounts.', isError=1 WHERE status='PENDING' AND tool LIKE 'whatsapp_%';`. Check the real table names in the schema's `@@map` lines first.
- [ ] **Step 3:** Write `scripts/whatsapp-reset.mjs`. It removes the old login files (`creds.json`, `app-state-*`, `pre-key-*`, `session-*`, `sender-key-*`) directly inside the auth folder, never its subfolders. It also removes upload files that have no `stored_file` row and are under the WhatsApp media path. Find that path in `lib/files/` first; if WhatsApp files aren't kept apart from other uploads, delete by the ids the migration removes, which means collecting them before the delete.
  - Ponytail note: if collecting those ids before the delete gets fiddly, the script does the collecting and deleting, and the migration only clears the rows. Keep whichever is simpler, but no orphaned files on disk.
- [ ] **Step 4:** Run `npx prisma migrate deploy && npx prisma generate`. Expect "All migrations have been successfully applied". `npx tsc --noEmit` will now fail in the WhatsApp files; that's expected, and Tasks 3 to 8 fix it.
- [ ] **Step 5:** Commit `feat(whatsapp): accounts in the database; old shared data removed`.

### Task 3: One connection per account

**Files:** Modify `lib/whatsapp/client.ts` and `instrumentation.ts`.

**Interfaces:**
- Consumes: the Task 2 models and `COMPANY_ACCOUNT_ID`.
- Produces:

```ts
export function getWaState(accountId: string): WaStateDTO
export function getSocket(accountId: string): WASocket | null
export function startWhatsApp(accountId: string): Promise<void>
export function stopWhatsApp(accountId: string, opts: { logout: boolean }): Promise<void>
export function flushWhatsApp(accountId: string): Promise<unknown>
export function downloadMedia(accountId: string, raw: string): ReturnType<typeof downloadMediaMessage>
export function hasSavedLogin(accountId: string): boolean
export function startSavedAccounts(): Promise<void>  // instrumentation; a 2 s gap between accounts
```

- [ ] **Step 1:** Replace the single runtime with `Map<string, Runtime>` on `globalThis.whatsappAccounts`. The auth folder is `path.join(AUTH_ROOT, accountId)`. Every store call receives `accountId`, and `setState` publishes through `publishToAccount(accountId, …)` from Task 4.
- [ ] **Step 2:** On `connection === "open"`, work out the phone. If another `WaAccount` already has that phone, call `sock.logout()`, delete this account's folder, and set the state to `{status:"off", error:<the Global Constraints message>}`. Add `error: string | null` to `WaStateDTO`. Otherwise:
  - If this account's stored `phone` is different and not null, first delete the account's chats (cascade) and its WhatsApp files (spec §10).
  - Then save `phone` and `linkedAt`.
- [ ] **Step 3:** On `loggedOut`, delete only this account's folder. Keep the `WaAccount` row and its chats.
- [ ] **Step 4:** In `instrumentation.ts`, call `startSavedAccounts()`.
- [ ] **Step 5:** Commit `feat(whatsapp): a connection per account` once Task 4 compiles. Tasks 3 and 4 can be committed together.

### Task 4: Storage scoped by account

**Files:** Modify `lib/whatsapp/store.ts`, `lib/whatsapp/types.ts` and `lib/realtime/events.ts`. Create `scripts/test-whatsapp-isolation.ts`. Modify `package.json` (add `"test:wa": "node scripts/run-server-ts.mjs scripts/test-whatsapp-isolation.ts"`).

**Interfaces:**
- Consumes: Task 1 and Task 2.
- Produces:
  - `ingestMessages(accountId, messages, opts)`, `applyEdit(accountId, jid, waId, text, live)`, `applyRevoke(accountId, jid, waId, live)`, `applyContacts(accountId, contacts)`, `applyChats(accountId, chats)`.
  - `listChats(accountId, q?, take?)`, `getMessagesPage(chatId, beforeId?)`, `chatTranscript(chatId, take?)`, `findChatByPhone(phone, accountIds: string[])`.
  - `publishToAccount(accountId, event)`, `waAccountsFor(user): Promise<WaAccountDTO[]>` (the accounts this user may use), and `requireChat(user, chatId): Promise<WaChat & { account: WaAccount }>`, which throws `"Chat not found."` when the chat doesn't exist or the user can't use its account.
  - `WaChatDTO` gains `id` and `accountId`. `WaMessageDTO` gains `chatId` (replacing `chatJid`) and `sentBy: string | null` (a name).
  - `WaAccountDTO = { id, kind, label, phone, state: WaStateDTO, canManage }`.
  - Realtime events gain `accountId` (`wa.state`, `wa.message`, `wa.message.update`, `wa.sync`).
- `publishToAccount` sends to `[account.userId]` for a personal account, and to every active non-CLIENT user for the company account. Cache that list for 60 s, as `ownerIds` does today.

- [ ] **Step 1: Write the failing isolation script**, in the style of `scripts/test-search-claims.ts`. It creates a company account and two personal accounts in the database, then:
  - ingests a fake message from jid `923001234567@s.whatsapp.net` into the company account and into personal A;
  - asserts `listChats(company)` has 1 chat, `listChats(A)` has 1 chat with a different `id`, and `listChats(B)` has 0;
  - asserts `findChatByPhone("03001234567", [B.id])` is null;
  - asserts `requireChat(memberB, chatOfA.id)` rejects with "Chat not found.", and `requireChat(ownerUser, chatOfA.id)` also rejects;
  - asserts `requireChat(memberB, companyChat.id)` resolves;
  - deletes everything it created.
- [ ] **Step 2:** `npm run test:wa` fails.
- [ ] **Step 3:** Implement. Every `db.waChat` lookup goes through `(accountId, jid)` or through a chat `id` that has already been checked.
- [ ] **Step 4:** `npm run test:wa` prints `ok`.
- [ ] **Step 5:** Commit `feat(whatsapp): chats and messages belong to an account`.

### Task 5: Server actions, media and files

**Files:** Modify `lib/actions/whatsapp.ts`, `app/api/whatsapp/media/[id]/route.ts`, `lib/files/access.ts` and `lib/voice/send.ts`.

**Interfaces:**
- Consumes: Tasks 1, 3 and 4.
- Produces:
  - `getWhatsAppAccounts(): Promise<WaAccountDTO[]>`
  - `linkWhatsApp(kind: "COMPANY" | "PERSONAL")`, which creates the `WaAccount` if it's missing (the company account's id is `"company"`, a personal account's `userId` is the user) and then starts it
  - `unlinkWhatsApp(accountId)` and `searchWhatsAppChats(accountId, q)`
  - `loadOlderWhatsApp(chatId, beforeId)`, `sendWhatsApp(chatId, body)`, `sendWhatsAppVoice(chatId, text, voice?)`, `editWhatsApp(messageId, body)`, `deleteWhatsApp(messageId)`, `markWhatsAppRead(chatId)` and `askAiAboutWhatsApp(chatId, mode)`
  - `storeVoiceNote(note, { uploadedById, channelId?, waAccountId? })`
- Rules:
  - `requireOwner` is gone; use `requireTeamUser`.
  - Every chat or message action resolves the chat with `requireChat` and uses `chat.accountId`'s socket.
  - Link and unlink use `canManageAccount`, and `logEvent` records `metadata: { account: "company" | "personal" }`.
  - Sends set `sentById: user.id` on the stored row: update it after `ingestMessages` by `(chatId, waId)`.
  - Editing or deleting a message: on the company account, anyone who can use it may edit or delete any message sent from the company number (matching WhatsApp, where whoever holds the phone can). On a personal account, only its owner can.
  - `setWhatsAppAi` stays OWNER only.
  - The media route checks `requireChat`-style access through the message's chat. `canReadFile` lets `file.waAccountId` through only when the user can use that account.

- [ ] **Step 1:** Add `"tests for actions"`: actions need a request context, so extend `test-whatsapp-isolation.ts` to call `canReadFile(memberB, fileOnA)` and expect `false`.
- [ ] **Step 2:** Implement. Run `npm run test:wa` and `npx tsc --noEmit`; the remaining errors should only be in the UI and AI files.
- [ ] **Step 3:** Commit `feat(whatsapp): actions, media and files checked per account`.

### Task 6: Settings → WhatsApp

**Files:** Modify `app/(crm)/settings/whatsapp/page.tsx`, `app/(crm)/settings/whatsapp/settings.tsx`, and `app/(crm)/settings/layout.tsx` (show the link to every team user).

**Interfaces:** Consumes `getWhatsAppAccounts`, `linkWhatsApp(kind)` and `unlinkWhatsApp(id)` from Task 5, and `wa.state` events filtered by `accountId`.

- [ ] **Step 1:** Show two cards, laid out as in spec §8.
  - The company card shows Link and Unlink only when `canManage`. Otherwise it reads "Connected · +92…" or "Not linked. Ask an Owner or Admin."
  - The personal card has the line "Only you can see these chats."
  - Each card shows its own QR code and its own error, for example the duplicate-number message.
  - The AI switch stays, for Owners only.
- [ ] **Step 2:** Check in the browser: a MEMBER sees both cards and has no company buttons.
- [ ] **Step 3:** Commit `feat(whatsapp): settings for company and personal accounts`.

### Task 7: Chat pages

**Files:**
- Modify `app/(crm)/chat/whatsapp/layout.tsx` and `page.tsx`.
- Rename `app/(crm)/chat/whatsapp/[jid]/` to `[chatId]/`.
- Modify `components/whatsapp/wa-chat-list.tsx`, `wa-conversation.tsx` and `wa-thread.tsx`, `components/chat/chat-source-switch.tsx`, and the place that renders the source switch (find it with a grep).
- Change `waChatHref(chatId)` in `lib/whatsapp/types.ts`.

**Interfaces:** Consumes the DTOs and events from Task 4 and the actions from Task 5.

- [ ] **Step 1:** The layout works out the current account in this order: `?account=`, then the `wa_account` cookie, then the company account, then the personal one. It must be one the user can use; otherwise point the user to Settings.
  - The chat page gets its account from `requireChat`, then `notFound()` on error.
  - A `Company | Personal` switch at the top of the list shows only linked, usable accounts. Picking one sets the cookie and goes to `?account=`.
- [ ] **Step 2:** Every `useRealtime` handler ignores events whose `accountId` isn't the current one. `wa-thread` matches on `event.message.chatId`.
- [ ] **Step 3:** For messages where `fromMe` is true and `sentBy` is set, show `Sent by {sentBy}` under the message, in muted small text, on the company account only.
- [ ] **Step 4:** `chat-source-switch` shows for every team user who can use at least one linked account. Check the sidebar and notification code for WhatsApp assumptions that only apply to Owners (grep for `wa.`).
- [ ] **Step 5:** Check in the browser as an Owner and as a Member: each sees only their own personal chats. Then commit `feat(whatsapp): pick company or personal in chat`.

### Task 8: AI assistant, MCP approvals and lead insights

**Files:** Modify `lib/ai/tools.ts`, `lib/mcp/approvals.ts`, `lib/whatsapp/ai.ts`, `lib/leads/ai.ts` and `lib/actions/leads.ts:493`.

**Interfaces:**
- Consumes: `waAccountsFor`, `requireChat`, `listChats` and `findChatByPhone(phone, accountIds)`.
- Produces: `whatsappContextFor(user, phone)` and `generateLeadInsights(leadId, user)`.
- Rules:
  - The WhatsApp tools are offered to any team user when `whatsappAiContext` is on, not just Owners.
  - `whatsapp_search_chats` takes an optional `account: "company" | "personal"`, searches every usable account, and returns `id`, `account` and the existing fields.
  - `whatsapp_read_chat`, `whatsapp_send` and `whatsapp_send_voice` take `chatId` instead of `jid`.
  - The approval title reads "Send a message to Ali on company WhatsApp" or "… on your personal WhatsApp", and the access check runs again when the request is approved.

- [ ] **Step 1:** Extend `test-whatsapp-isolation.ts`: `whatsappContextFor(memberB, "+92 300 1234567")` returns null while only A's personal account has that chat.
- [ ] **Step 2:** Implement. `npx tsc --noEmit` passes, and `npm test` and `npm run test:wa` pass.
- [ ] **Step 3:** Commit `feat(whatsapp): AI, Claude and lead insights respect accounts`.

### Task 9: Deactivation and role changes

**Files:** Modify `lib/actions/team.ts` (`setStatus`, `changeRole`, `removeMember`).

**Interfaces:** Consumes `stopWhatsApp(accountId, { logout: true })`.

- [ ] **Step 1:** In `setStatus` to anything other than ACTIVE, and in `changeRole` to CLIENT, stop the person's personal account if they have one: logout, then delete its folder. Keep the rows.
  - In `removeMember`, stop the account before the user row is deleted, which removes the rows through the cascade.
  - Wrap each stop in `.catch(() => {})` so a WhatsApp failure never blocks a team change.
- [ ] **Step 2:** Check by hand on the local server: deactivating a member who has a linked phone stops that phone's connection, and the server log has no error.
- [ ] **Step 3:** Commit `feat(whatsapp): stop a person's WhatsApp when they leave`.

### Task 10: Final check

- [ ] `npx tsc --noEmit`, `npm test`, `npm run test:wa` and `npm run lint` all pass.
- [ ] Spec §12 by hand, with two real phones on the local server:
  - link company as the Owner;
  - link personal phones as the Owner and as a Member;
  - each person sees only their own personal chats, and both see the company chats;
  - unlinking one leaves the other two connected;
  - linking a number that's already linked is refused.
- [ ] Update `CONTEXT.md`'s WhatsApp section in a few lines, then commit.
