import type { Metadata } from "next"

import { McpTokenCard } from "@/components/mcp/mcp-token-card"
import { requireTeamUser } from "@/lib/auth/dal"
import { generatePersonalMcpToken, revokePersonalMcpToken } from "@/lib/actions/mcp"
import { generateMcpToken, revokeMcpToken } from "@/lib/actions/settings"
import { db } from "@/lib/db"

export const metadata: Metadata = { title: "MCP settings" }

export default async function McpSettingsPage() {
  const user = await requireTeamUser()
  const endpoint = `${(process.env.APP_URL ?? "").replace(/\/$/, "")}/api/mcp`
  const [me, org] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: user.id }, select: { mcpTokenHash: true, mcpTokenCreatedAt: true, mcpTokenLastUsedAt: true } }),
    user.role === "OWNER" ? db.orgSettings.findUnique({ where: { id: "org" }, select: { mcpTokenHash: true, mcpTokenCreatedAt: true } }) : null,
  ])

  return (
    <div className="flex flex-col gap-8">
      <McpTokenCard
        title="Your MCP access"
        description="Connect an AI assistant to the CRM as you. It sees and changes only what your role allows: leads, clients, projects, chat and more."
        endpoint={endpoint}
        configured={Boolean(me.mcpTokenHash)}
        createdAt={me.mcpTokenCreatedAt?.toISOString() ?? null}
        lastUsedAt={me.mcpTokenLastUsedAt?.toISOString() ?? null}
        verifyTool="crm_overview"
        generate={generatePersonalMcpToken}
        revoke={revokePersonalMcpToken}
      />
      {org?.mcpTokenHash && (
        <McpTokenCard
          title="Studio token (legacy)"
          description="The older shared token. It acts as the Owner. Prefer personal tokens, then revoke this one."
          endpoint={endpoint}
          configured
          createdAt={org.mcpTokenCreatedAt?.toISOString() ?? null}
          verifyTool="crm_overview"
          generate={generateMcpToken}
          revoke={revokeMcpToken}
        />
      )}
    </div>
  )
}
