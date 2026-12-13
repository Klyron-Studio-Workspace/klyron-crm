"use client"

import * as React from "react"
import { CheckIcon, CopyIcon, KeyRoundIcon } from "lucide-react"

import { CopySecret } from "@/components/forms/copy-secret"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useToast } from "@/components/ui/toast"
import { formatDateTime } from "@/lib/format"

type Action<T = object> = () => Promise<({ ok: true } & T) | { ok: false; error: string }>

type McpTokenCardProps = {
  title: string
  description: string
  endpoint: string
  configured: boolean
  createdAt: string | null
  lastUsedAt?: string | null
  /** Read-only tool the setup prompt uses to check the connection. */
  verifyTool: string
  generate: Action<{ token: string }>
  revoke: Action
}

const assistants = ["ChatGPT", "Codex", "Gemini"]

function McpTokenCard({ title, description, endpoint, configured, createdAt, lastUsedAt, verifyTool, generate, revoke }: McpTokenCardProps) {
  const toast = useToast()
  const [pending, startTransition] = React.useTransition()
  const [token, setToken] = React.useState<string | null>(null)
  const [revoked, setRevoked] = React.useState(false)
  const active = Boolean(token) || (configured && !revoked)

  function onGenerate() {
    startTransition(async () => {
      const result = await generate()
      if (!result.ok) toast.add({ type: "error", title: "Couldn't generate token", description: result.error })
      else {
        setRevoked(false)
        setToken(result.token)
      }
    })
  }

  function onRevoke() {
    startTransition(async () => {
      const result = await revoke()
      if (!result.ok) toast.add({ type: "error", title: "Couldn't revoke token", description: result.error })
      else {
        setToken(null)
        setRevoked(true)
        toast.add({ type: "success", title: "MCP access revoked" })
      }
    })
  }

  const status = token
    ? configured ? "The previous token stopped working immediately." : "Token created."
    : active
      ? `Active token created ${createdAt ? formatDateTime(new Date(createdAt)) : "previously"}${lastUsedAt ? `, last used ${formatDateTime(new Date(lastUsedAt))}` : ", not used yet"}.`
      : "No active token."

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <Card>
        <CardHeader className="border-b">
          <CardTitle className="flex items-center gap-2 text-base font-semibold"><KeyRoundIcon aria-hidden className="size-4 text-primary" />{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <div className="text-sm">
            <p className="font-medium">Endpoint</p>
            <code className="mt-1 block rounded-md bg-surface px-3 py-2 text-xs break-all select-all">{endpoint}</code>
          </div>
          {token && (
            <div className="flex flex-col gap-2">
              <p className="text-sm font-medium">Copy this token now—it won&rsquo;t be shown again.</p>
              <CopySecret value={token} label="MCP bearer token" />
            </div>
          )}
          <p suppressHydrationWarning className="text-sm text-muted-foreground">{status}</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={pending} onClick={onGenerate}>{pending ? "Working…" : active ? "Rotate token" : "Generate token"}</Button>
            {active && <Button variant="destructive" disabled={pending} onClick={onRevoke}>Revoke access</Button>}
          </div>
        </CardContent>
      </Card>
      {active && (
        <Card>
          <CardHeader className="border-b">
            <CardTitle className="text-base font-semibold">Setup prompts</CardTitle>
            <CardDescription>In Claude, add it yourself. For the others, copy a prompt into the assistant.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="rounded-lg border border-border p-3 text-sm">
              <p className="font-medium">Claude (web, desktop and Claude Code)</p>
              <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted-foreground">
                <li>On claude.ai, open Settings, then Connectors, and add a custom connector.</li>
                <li>Paste the endpoint above as the URL.</li>
                <li>For authentication choose API key, sent as Authorization: Bearer, and paste the token.</li>
                <li>In a new chat, ask Claude to run {verifyTool}.</li>
              </ol>
            </div>
            {assistants.map((assistant) => (
              <SetupPrompt key={assistant} assistant={assistant} endpoint={endpoint} verifyTool={verifyTool} />
            ))}
            <p className="text-xs text-muted-foreground">Never paste the token into a chat. Type it only into the assistant&rsquo;s own connector or settings screen.</p>
          </CardContent>
        </Card>
      )}
    </div>
  )
}

function SetupPrompt({ assistant, endpoint, verifyTool }: { assistant: string; endpoint: string; verifyTool: string }) {
  const [copied, setCopied] = React.useState(false)
  const prompt = `Help me connect this remote MCP server to ${assistant} for my user account.\n\nServer URL: ${endpoint}\nAuthentication: Bearer token (I have it and will enter it myself; never ask me to paste it into this chat)\n\nUse ${assistant}'s current supported method for adding a remote HTTP MCP server. Tell me exactly where to enter the token, then verify the connection by calling the read-only ${verifyTool} tool. Ask me to take over for any account sign-in or confirmation step.`

  async function copy() {
    await navigator.clipboard.writeText(prompt)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
      <div className="min-w-0">
        <p className="text-sm font-medium">{assistant}</p>
        <p className="text-xs text-muted-foreground">Remote HTTP MCP with bearer authentication</p>
      </div>
      <Button type="button" variant="secondary" size="sm" onClick={copy}>
        {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
        {copied ? "Copied" : "Copy prompt"}
      </Button>
    </div>
  )
}

export { McpTokenCard }
