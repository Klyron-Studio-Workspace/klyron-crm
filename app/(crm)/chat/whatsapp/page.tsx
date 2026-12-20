import type { Metadata } from "next"

export const metadata: Metadata = { title: "WhatsApp" }

export default function WhatsAppIndexPage() {
  return (
    <section className="hidden min-h-0 flex-col items-center justify-center gap-2 p-8 text-center md:flex">
      <p className="text-sm font-medium">Pick a chat.</p>
      <p className="max-w-sm text-sm text-muted-foreground">Choose a conversation on the left to read and reply.</p>
    </section>
  )
}
