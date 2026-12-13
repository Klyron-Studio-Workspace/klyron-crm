import "server-only"

import { z } from "zod"

import type { CurrentUser } from "@/lib/auth/dal"
import { isTeamRole } from "@/lib/auth/permissions"
import { channelAudience, findAccessibleChannel } from "@/lib/chat/access"
import { replyWithAi } from "@/lib/chat/ai"
import { validateMentions } from "@/lib/chat/mention-server"
import { plainText } from "@/lib/chat/mentions"
import { messageInclude, toMessageDTO } from "@/lib/chat/queries"
import { db } from "@/lib/db"
import type { Channel } from "@/lib/generated/prisma/client"
import type { Role } from "@/lib/generated/prisma/enums"
import { notify } from "@/lib/notifications"
import { isOnline, publish } from "@/lib/realtime/bus"

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string }

/** Sending a message, shared by the chat UI (server action) and MCP. The caller checks chat WRITE access. */
export function chatLink(user: { role: Role }, channelId: string) {
  return isTeamRole(user.role) ? `/chat/${channelId}` : "/portal/chat"
}

export const sendSchema = z.object({
  channelId: z.string().min(1),
  body: z.string().max(10_000, "Messages can be up to 10,000 characters."),
  fileIds: z.array(z.string()).max(20, "Attach up to 20 files per message."),
})

export async function postMessage(user: CurrentUser, input: z.input<typeof sendSchema>): Promise<Result<{ messageId: string }>> {
  const parsed = sendSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid message." }
  const body = parsed.data.body.trim()
  const fileIds = [...new Set(parsed.data.fileIds)]
  if (!body && fileIds.length === 0) return { ok: false, error: "Write a message or attach a file." }

  const channel = await findAccessibleChannel(user, parsed.data.channelId)
  if (!channel) return { ok: false, error: "Conversation not found." }
  const mentions = await validateMentions(user, channel, body)

  // Only the sender's own pending uploads for this channel can be attached.
  if (fileIds.length) {
    const owned = await db.storedFile.count({
      where: { id: { in: fileIds }, uploadedById: user.id, channelId: channel.id, messageId: null },
    })
    if (owned !== fileIds.length) return { ok: false, error: "Some attachments are no longer available. Remove them and try again." }
  }

  const now = new Date()
  const created = await db.$transaction(async (tx) => {
    const message = await tx.message.create({
      data: { channelId: channel.id, authorId: user.id, authorName: user.name, body: mentions.body },
    })
    if (fileIds.length) await tx.storedFile.updateMany({ where: { id: { in: fileIds } }, data: { messageId: message.id } })
    await tx.channel.update({ where: { id: channel.id }, data: { lastMessageAt: now } })
    await tx.channelMember.upsert({
      where: { channelId_userId: { channelId: channel.id, userId: user.id } },
      create: { channelId: channel.id, userId: user.id, lastReadAt: now },
      update: { lastReadAt: now },
    })
    return tx.message.findUniqueOrThrow({ where: { id: message.id }, include: messageInclude })
  })

  const dto = toMessageDTO(created)
  const audience = await channelAudience(channel)
  publish(audience, { type: "message", channelId: channel.id, message: dto })
  await notifyMentioned(user, channel, mentions.userIds, mentions.body)
  await notifyAboutMessage(user, channel, audience, plainText(mentions.body), fileIds.length, new Set(mentions.userIds))
  if (mentions.askAi) void replyWithAi(channel.id, { id: user.id, name: user.name }, [...mentions.fileIds, ...fileIds])
  return { ok: true, messageId: created.id }
}

/** "@Sara" always notifies Sara (even in busy team channels), by email too when she's away. */
async function notifyMentioned(author: CurrentUser, channel: Channel & { client: { name: string } | null }, userIds: string[], body: string) {
  if (userIds.length === 0) return
  const where =
    channel.kind === "CLIENT" ? (channel.client?.name ?? "a client chat") : channel.kind === "DIRECT" ? "a direct message" : `${channel.kind === "TEAM" ? "#" : ""}${channel.name ?? "a conversation"}`
  const text = plainText(body)
  const preview = text.length > 160 ? `${text.slice(0, 160)}…` : text
  const rows = await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, role: true } })
  for (const row of rows) {
    await notify({
      userIds: [row.id],
      type: "chat.mention",
      title: `${author.name} mentioned you in ${where}`,
      body: preview,
      link: chatLink(row, channel.id),
      email: "if-offline",
    })
  }
}

/**
 * Chat notifications go to people who are offline, once per conversation until
 * they read it. Online users already see unread badges live.
 */
async function notifyAboutMessage(
  author: CurrentUser,
  channel: Channel & { client: { name: string } | null },
  audience: string[],
  body: string,
  fileCount: number,
  /** Already notified as a mention. */
  skip: Set<string> = new Set()
) {
  if (channel.kind === "TEAM") return
  const preview = body ? (body.length > 140 ? `${body.slice(0, 140)}…` : body) : fileCount === 1 ? "Sent a file" : `Sent ${fileCount} files`

  let recipients: string[]
  let title: string
  if (channel.kind === "DIRECT" || channel.kind === "GROUP") {
    recipients = audience
    title = channel.kind === "GROUP" ? `${author.name} in ${channel.name ?? "a group"}` : `${author.name} sent you a message`
  } else if (!isTeamRole(author.role)) {
    // From the client: the people who work with them (or Owners/Admins if nobody does).
    const related = await db.user.findMany({
      where: {
        status: "ACTIVE",
        id: { in: audience },
        OR: [
          { clientsOwned: { some: { id: channel.clientId! } } },
          { projectsOwned: { some: { clientId: channel.clientId!, status: { in: ["PLANNING", "ACTIVE", "ON_HOLD"] } } } },
          { projectMembership: { some: { project: { clientId: channel.clientId!, status: { in: ["PLANNING", "ACTIVE", "ON_HOLD"] } } } } },
        ],
      },
      select: { id: true },
    })
    recipients = related.length
      ? related.map((u) => u.id)
      : (await db.user.findMany({ where: { status: "ACTIVE", role: { in: ["OWNER", "ADMIN"] }, id: { in: audience } }, select: { id: true } })).map((u) => u.id)
    title = `${channel.client?.name ?? "A client"}: message from ${author.name}`
  } else {
    // From the team: the client's portal accounts.
    const accounts = await db.user.findMany({
      where: { role: "CLIENT", clientId: channel.clientId!, status: "ACTIVE", id: { in: audience } },
      select: { id: true },
    })
    recipients = accounts.map((a) => a.id)
    title = `New message from Klyron Studio`
  }

  const offline = recipients.filter((id) => id !== author.id && !skip.has(id) && !isOnline(id))
  if (offline.length === 0) return
  const pending = await db.notification.findMany({
    where: { userId: { in: offline }, type: "chat.message", readAt: null, link: { in: [`/chat/${channel.id}`, "/portal/chat"] } },
    select: { userId: true, link: true },
  })
  const recipientsRows = await db.user.findMany({ where: { id: { in: offline } }, select: { id: true, role: true } })
  for (const recipient of recipientsRows) {
    const link = chatLink(recipient, channel.id)
    if (pending.some((p) => p.userId === recipient.id && p.link === link)) continue
    await notify({ userIds: [recipient.id], type: "chat.message", title, body: preview, link, email: "if-offline" })
  }
}
