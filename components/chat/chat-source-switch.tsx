"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"

import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

const sources = [
  { key: "team", label: "Team", href: "/chat" },
  { key: "whatsapp", label: "WhatsApp", href: "/chat/whatsapp" },
] as const

/** Team chat ↔ WhatsApp. Shown to team users with a linked WhatsApp account they may use. */
function ChatSourceSwitch({ className }: { className?: string }) {
  const pathname = usePathname()
  const active = pathname === "/chat/whatsapp" || pathname.startsWith("/chat/whatsapp/") ? "whatsapp" : "team"
  return (
    <nav aria-label="Chat source" className={cn("flex w-fit shrink-0 gap-0.5 rounded-full border border-border bg-background p-0.5", className)}>
      {sources.map((source) => (
        <Badge
          key={source.key}
          variant={active === source.key ? "default" : "ghost"}
          className="h-7 px-2.5"
          render={<Link href={source.href} aria-current={active === source.key ? "page" : undefined} />}
        >
          {source.label}
        </Badge>
      ))}
    </nav>
  )
}

export { ChatSourceSwitch }
