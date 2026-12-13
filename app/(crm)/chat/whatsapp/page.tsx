import type { Metadata } from "next"
import Link from "next/link"

import { getWaState } from "@/lib/whatsapp/client"

export const metadata: Metadata = { title: "WhatsApp" }

export default function WhatsAppIndexPage() {
  const connected = getWaState().status === "open"
  return (
    <section className="hidden min-h-0 flex-col items-center justify-center gap-2 p-8 text-center md:flex">
      <p className="text-sm font-medium">{connected ? "Pick a chat." : "WhatsApp isn't connected."}</p>
      <p className="max-w-sm text-sm text-muted-foreground">
        {connected ? (
          "Choose a conversation on the left to read and reply."
        ) : (
          <>
            Stored chats are still readable. To send or get new messages,{" "}
            <Link href="/settings/whatsapp" className="link">
              link WhatsApp in Settings
            </Link>
            .
          </>
        )}
      </p>
    </section>
  )
}
