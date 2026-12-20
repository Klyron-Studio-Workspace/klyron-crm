/**
 * Database test for WhatsApp privacy: the same contact in the company account and in a personal
 * account are two separate chats, and nobody reaches a personal chat but its owner.
 * Uses the local database from .env; everything it creates is removed after.
 *
 *   npm run test:wa
 */
import assert from "node:assert/strict"

process.loadEnvFile(".env")

const { db } = await import("@/lib/db")
const { COMPANY_ACCOUNT_ID } = await import("@/lib/whatsapp/access")
const { canReadFile } = await import("@/lib/files/access")
const { whatsappContextFor } = await import("@/lib/whatsapp/ai")
const { findChatByPhone, ingestMessages, listChats, phoneTakenMessage, requireChat } = await import("@/lib/whatsapp/store")

const PREFIX = "wa-isolation-test-"
const JID = "923001234567@s.whatsapp.net"
const aiWasOn = (await db.orgSettings.upsert({ where: { id: "org" }, create: { id: "org" }, update: {} })).whatsappAiContext
const createdCompany = !(await db.waAccount.findUnique({ where: { id: COMPANY_ACCOUNT_ID } }))

async function clean() {
  await db.waAccount.deleteMany({ where: { user: { email: { startsWith: PREFIX } } } })
  if (createdCompany) await db.waAccount.deleteMany({ where: { id: COMPANY_ACCOUNT_ID } })
  else await db.waChat.deleteMany({ where: { accountId: COMPANY_ACCOUNT_ID, jid: JID, messages: { every: { waId: { startsWith: PREFIX } } } } })
  await db.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
  await db.orgSettings.update({ where: { id: "org" }, data: { whatsappAiContext: aiWasOn } })
}

const user = (name: string, role: "OWNER" | "MEMBER") =>
  db.user.create({ data: { email: `${PREFIX}${name}@example.test`, name, role, passwordHash: "x" } })

try {
  await clean()
  const [userA, userB, owner] = await Promise.all([user("a", "MEMBER"), user("b", "MEMBER"), user("owner", "OWNER")])
  if (createdCompany) await db.waAccount.create({ data: { id: COMPANY_ACCOUNT_ID, kind: "COMPANY" } })
  const a = await db.waAccount.create({ data: { kind: "PERSONAL", userId: userA.id } })
  const b = await db.waAccount.create({ data: { kind: "PERSONAL", userId: userB.id } })

  const message = (id: string) => ({ key: { remoteJid: JID, id: PREFIX + id, fromMe: false }, message: { conversation: "hello" }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: "Test" })
  await ingestMessages(a.id, [message("1")] as never, { live: false, countUnread: true })
  await db.orgSettings.update({ where: { id: "org" }, data: { whatsappAiContext: true } })
  assert.equal(await whatsappContextFor(userB, "+92 300 1234567"), null, "lead insights for B don't read A's personal chat")
  assert.match((await whatsappContextFor(userA, "+92 300 1234567")) ?? "", /hello/, "A's lead insights do")
  await ingestMessages(COMPANY_ACCOUNT_ID, [message("1")] as never, { live: false, countUnread: true })

  const companyChats = (await listChats(COMPANY_ACCOUNT_ID)).filter((c) => c.jid === JID)
  const chatsA = await listChats(a.id)
  assert.equal(companyChats.length, 1, "company has the chat")
  assert.equal(chatsA.length, 1, "A has the chat")
  assert.notEqual(chatsA[0].id, companyChats[0].id, "same contact, two separate chats")
  assert.equal((await listChats(b.id)).length, 0, "B sees nothing")
  assert.equal(await findChatByPhone("03001234567", [b.id]), null, "phone search stays inside B's accounts")

  await assert.rejects(requireChat(userB, chatsA[0].id), /Chat not found\./, "B can't open A's chat")
  await assert.rejects(requireChat(owner, chatsA[0].id), /Chat not found\./, "an Owner can't open A's chat")
  await assert.rejects(requireChat({ ...userA, status: "DISABLED" }, chatsA[0].id), /Chat not found\./, "an inactive owner can't either")
  assert.equal((await requireChat(userA, chatsA[0].id)).id, chatsA[0].id, "A opens their own chat")
  assert.equal((await requireChat(userB, companyChats[0].id)).id, companyChats[0].id, "B opens the company chat")
  await db.waAccount.update({ where: { id: a.id }, data: { phone: "+923009999999" } })
  assert.equal(await phoneTakenMessage(b.id, "+923009999999", () => false), null, "an unlinked account with the number doesn't block it")
  assert.match((await phoneTakenMessage(b.id, "+92 300 9999999", (id) => id === a.id)) ?? "", /already linked as a's personal WhatsApp\./, "a live link does")

  const file = await db.storedFile.create({ data: { storageKey: `${PREFIX}file`, name: "photo.jpg", mimeType: "image/jpeg", size: BigInt(1), kind: "IMAGE", whatsapp: true, waAccountId: a.id } })
  const asUser = (u: typeof userA) => ({ ...u, title: null, clientId: null, sessionId: "test" })
  assert.equal(await canReadFile(asUser(userB), file), false, "B can't read a file from A's account")
  assert.equal(await canReadFile(asUser(owner), file), false, "an Owner can't either")
  assert.equal(await canReadFile(asUser(userA), file), true, "A reads their own file")
  console.log("ok: company and personal chats stay apart")
} finally {
  await clean()
  await db.$disconnect()
}
