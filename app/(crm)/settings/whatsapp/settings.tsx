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
import type { WaStateDTO } from "@/lib/whatsapp/types"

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

function WhatsAppSettings({ initialState, aiOn, aiConfigured }: { initialState: WaStateDTO; aiOn: boolean; aiConfigured: boolean }) {
  const toast = useToast()
  const [state, setState] = React.useState(initialState)
  const [pending, startTransition] = React.useTransition()

  useRealtime((event) => {
    if (event.type === "wa.state") setState(event.state)
  })

  const status = STATUS[state.status]

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <Card>
        <CardHeader className="border-b">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <MessageCircleIcon aria-hidden className="size-4 text-primary" />
            WhatsApp
            <Badge variant={status.variant}>{status.label}</Badge>
          </CardTitle>
          <CardDescription>
            Link your WhatsApp to read, send, edit and delete messages from the CRM&rsquo;s Chat page. Only Owners can see it.
          </CardDescription>
        </CardHeader>
        <CardContent className="gap-5">
          {state.status === "open" && (
            <p className="text-sm">
              Linked to <span className="font-medium">{state.me ?? "your WhatsApp"}</span>.{" "}
              <Link href="/chat/whatsapp" className="link">
                Open WhatsApp chats
              </Link>
            </p>
          )}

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

          <p className="rounded-lg border border-warning/30 bg-warning-tint px-3 py-2 text-sm text-warning">
            WhatsApp doesn&rsquo;t officially support linking other apps this way and can restrict the number. A separate work
            number is safer than your personal one.
          </p>

          <div className="flex flex-wrap gap-2">
            {state.status === "off" && (
              <Button
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    setState(await linkWhatsApp())
                  })
                }
              >
                Link WhatsApp
              </Button>
            )}
            {state.status !== "off" && (
              <Button
                variant="destructive"
                disabled={pending}
                onClick={() => {
                  if (!window.confirm("Unlink WhatsApp? Stored messages stay in the CRM, but no new ones will arrive.")) return
                  startTransition(async () => {
                    const result = await unlinkWhatsApp()
                    if (!result.ok) toast.add({ type: "error", title: "Couldn't unlink", description: result.error })
                  })
                }}
              >
                {state.status === "open" ? "Unlink" : "Cancel"}
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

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
    </div>
  )
}

export { WhatsAppSettings }
