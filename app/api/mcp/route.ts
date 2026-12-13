import { handleMcp, resolveMcpUser } from "@/lib/mcp/server"

export async function POST(request: Request) {
  const user = await resolveMcpUser(request.headers.get("authorization"))
  if (!user) return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer" } })
  try {
    const response = await handleMcp(user, await request.json())
    return response ? Response.json(response) : new Response(null, { status: 202 })
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid request"
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32602, message } }, { status: 400 })
  }
}
