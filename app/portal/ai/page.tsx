import type { Metadata } from "next"

import { PageHeader } from "@/components/layout/page-header"
import { McpTokenCard } from "@/components/mcp/mcp-token-card"
import { generatePersonalMcpToken, revokePersonalMcpToken } from "@/lib/actions/mcp"
import { requireClientUser } from "@/lib/auth/dal"
import { db } from "@/lib/db"

export const metadata: Metadata = { title: "AI access" }

export default async function PortalAiAccessPage() {
  const user = await requireClientUser()
  const me = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { mcpTokenHash: true, mcpTokenCreatedAt: true, mcpTokenLastUsedAt: true } })

  return (
    <>
      <PageHeader title="AI access" description="Let your own AI assistant check your projects, invoices, files and messages with Klyron Studio." />
      <McpTokenCard
        title="Your MCP access"
        description="The assistant acts as you and sees only what this portal shows you. It can also send messages to the Klyron team on your behalf."
        endpoint={`${(process.env.APP_URL ?? "").replace(/\/$/, "")}/api/mcp`}
        configured={Boolean(me.mcpTokenHash)}
        createdAt={me.mcpTokenCreatedAt?.toISOString() ?? null}
        lastUsedAt={me.mcpTokenLastUsedAt?.toISOString() ?? null}
        verifyTool="my_account"
        generate={generatePersonalMcpToken}
        revoke={revokePersonalMcpToken}
      />
    </>
  )
}
