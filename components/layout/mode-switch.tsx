"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"

import { Badge } from "@/components/ui/badge"
import { isProductivityPath } from "@/lib/navigation"

const modes = [
  { key: "company", label: "Company", href: "/" },
  { key: "productivity", label: "Productivity", href: "/productivity" },
] as const

/** Switch between the Company and Productivity layouts. The mode comes from the URL. */
function ModeSwitch() {
  const active = isProductivityPath(usePathname()) ? "productivity" : "company"

  return (
    <nav
      aria-label="Workspace mode"
      className="flex gap-0.5 rounded-full border border-border bg-background p-0.5 group-data-[collapsible=icon]:hidden"
    >
      {modes.map((mode) => (
        <Badge
          key={mode.key}
          variant={active === mode.key ? "default" : "ghost"}
          className="h-7 px-2.5"
          render={<Link href={mode.href} aria-current={active === mode.key ? "page" : undefined} />}
        >
          {mode.label}
        </Badge>
      ))}
    </nav>
  )
}

export { ModeSwitch }
