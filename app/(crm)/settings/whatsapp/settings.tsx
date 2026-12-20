"use client"

import * as React from "react"
import Link from "next/link"
import QRCode from "qrcode"
import { MessageCircleIcon, SparklesIcon } from "lucide-react"

import { useRealtime } from "@/components/realtime/realtime-provider"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useToast } from "@/components/ui/toast"
import { linkWhatsApp, setWhatsAppAi, unlinkWhatsApp } from "@/lib/actions/whatsapp"
import type { WaAccountDTO, WaStateDTO } from "@/lib/whatsapp/types"

const STATUS: Record<WaStateDTO["status"], { label: string; variant: "success" | "warning" | "neutral" }> = {
  open: { label: "Connected", variant: "success" },
  qr: { label: "Waiting for scan", variant: "warning" },
  connecting: { label: "Connecting", variant: "warning" },
  off: { label: "Not connected", variant: "neutral" },
}

function QrImage({ value }: { value: string }) {
  const [src, setSrc] = React.useState<string | null>(null)
  React.useEffect(() => {
    let cancelled = false
    QRCode.toDataURL(value, { margin: 1, width: 264 }).then((url) => !cancelled && setSrc(url))
    return () => {
      cancelled = true
    }
  }, [value])
  return (
    <div className="flex size-[280px] items-center justify-center rounded-lg border border-border bg-white p-2">
      {/* eslint-disable-next-line @next/next/no-img-element -- generated data URL */}
      {src ? <img src={src} alt="WhatsApp link QR code" width={264} height={264} /> : <span className="text-sm text-neutral-500">Loading…</span>}
    </div>
  )
}

function AccountCard({ initial, title, description }: { initial: WaAccountDTO; title: string; description: string }) {
  const toast = useToast()
  const [account, setAccount] = React.useState(initial)
  const [pending, startTransition] = React.useTransition()
  const { state, canManage } = account

  useRealtime((event) => {
    if (event.type === "wa.state" && event.accountId === account.id) setAccount((prev) => ({ ...prev, state: event.state }))
  })

  const status = STATUS[state.status]
  const phone = state.me ?? account.phone

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2 text-base font-semibold">
          <MessageCircleIcon aria-hidden className="size-4 text-primary" />
          {title}
          <Badge variant={status.variant}>{status.label}</Badge>
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="gap-4">
        {!canManage ? (
          <p className="text-sm">{state.status === "open" ? `Connected · ${phone ?? "WhatsApp"}` : "Not linked. Ask an Owner or Admin."}</p>
        ) : (
          <>
            {state.status === "open" && (
              <p className="text-sm">
                Connected · <span className="font-medium">{phone ?? "WhatsApp"}</span>.{" "}
                <Link href={`/chat/whatsapp?account=${encodeURIComponent(account.id)}`} className="link">
                  Open chats
                </Link>
              </p>
            )}
            {state.status === "off" && !state.error && <p className="text-sm text-muted-foreground">Not linked.</p>}

            {state.status === "qr" && state.qr && (
              <div className="flex flex-col items-start gap-3">
                <QrImage value={state.qr} />
                <ol className="list-decimal pl-5 text-sm text-muted-foreground">
                  <li>Open WhatsApp on your phone.</li>
                  <li>Go to Settings → Linked devices → Link a device.</li>
                  <li>Point your phone at this code. It refreshes every 20 seconds or so.</li>
                </ol>
              </div>
            )}

            {state.status === "connecting" && <p className="text-sm text-muted-foreground">Connecting to WhatsApp…</p>}

            {state.error && (
              <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive-tint px-3 py-2 text-sm text-destructive">
                {state.error}
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              {state.status === "off" && (
                <Button
                  disabled={pending}
                  onClick={() =>
                    startTransition(async () => {
                      const result = await linkWhatsApp(account.kind)
                      if (result.ok) setAccount(result.account)
                      else
                        toast.add({
                          type: "error",
                          title: "Couldn't link",
                          description: result.error,
                        })
                    })
                  }
                >
                  Link with QR code
                </Button>
              )}
              {state.status !== "off" && (
                <Button
                  variant="destructive"
                  disabled={pending}
                  onClick={() => {
                    if (!window.confirm("Unlink this WhatsApp? Stored messages stay in the CRM, but no new ones will arrive.")) return
                    startTransition(async () => {
                      const result = await unlinkWhatsApp(account.id)
                      if (!result.ok)
                        toast.add({
                          type: "error",
                          title: "Couldn't unlink",
                          description: result.error,
                        })
                    })
                  }}
                >
                  {state.status === "open" ? "Unlink" : "Cancel"}
                </Button>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}

type WhatsAppSettingsProps = {
  company: WaAccountDTO
  personal: WaAccountDTO
  isOwner: boolean
  aiOn: boolean
  aiConfigured: boolean
}

function WhatsAppSettings({ company, personal, isOwner, aiOn, aiConfigured }: WhatsAppSettingsProps) {
  const toast = useToast()
  const [pending, startTransition] = React.useTransition()

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <div className="grid gap-6 md:grid-cols-2">
        <AccountCard initial={company} title="Company WhatsApp" description="Everyone on the team can use it." />
        <AccountCard initial={personal} title="Your personal WhatsApp" description="Only you can see these chats." />
      </div>

      <p className="rounded-lg border border-warning/30 bg-warning-tint px-3 py-2 text-sm text-warning">
        WhatsApp doesn&rsquo;t officially support linking other apps this way and can restrict the number. A separate work number is safer than your personal
        one.
      </p>

      {isOwner && (
      <Card>
        <CardHeader className="border-b">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <SparklesIcon aria-hidden className="size-4 text-primary" />
            AI access to WhatsApp
            <Badge variant={aiOn ? "success" : "neutral"}>{aiOn ? "On" : "Off"}</Badge>
          </CardTitle>
          <CardDescription>
            When on, the AI can read stored WhatsApp messages: lead insights include the chat with the lead&rsquo;s phone number,
            and each WhatsApp chat gets Summarise and Draft reply buttons. Messages are sent to the AI provider (Groq) only when
            one of these is used.
          </CardDescription>
        </CardHeader>
        <CardContent className="gap-3">
          {!aiConfigured && <p className="text-sm text-muted-foreground">AI isn&rsquo;t set up on this server (GROQ_API_KEY is missing).</p>}
          <div>
            <Button
              variant={aiOn ? "outline" : "default"}
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  const result = await setWhatsAppAi(!aiOn)
                  if (!result.ok) toast.add({ type: "error", title: "Couldn't change AI access", description: result.error })
                })
              }
            >
              {aiOn ? "Turn off" : "Turn on"}
            </Button>
          </div>
        </CardContent>
      </Card>
      )}
    </div>
  )
}

export { WhatsAppSettings }
