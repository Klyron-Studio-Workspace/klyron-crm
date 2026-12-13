import {
  BuildingIcon,
  LandmarkIcon,
  FolderKanbanIcon,
  FolderOpenIcon,
  MailIcon,
  MessagesSquareIcon,
  VideoIcon,
  KanbanSquareIcon,
  LayoutDashboardIcon,
  PaletteIcon,
  PanelsTopLeftIcon,
  RadarIcon,
  SparklesIcon,
  ShieldCheckIcon,
  SettingsIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react"

import type { ModuleKey } from "@/lib/auth/permissions"

export type NavItem = {
  title: string
  href: string
  icon: LucideIcon
  /** Hidden unless the user can read this module. */
  module?: ModuleKey
}

export type NavSection = {
  label: string
  items: NavItem[]
}

export const navSections: NavSection[] = [
  {
    label: "Workspace",
    items: [
      { title: "Dashboard", href: "/", icon: LayoutDashboardIcon },
      { title: "AI", href: "/ai", icon: SparklesIcon },
      { title: "Approvals", href: "/approvals", icon: ShieldCheckIcon },
      { title: "Leads", href: "/leads", icon: KanbanSquareIcon, module: "leads" },
      { title: "Clients", href: "/clients", icon: BuildingIcon, module: "clients" },
      { title: "Projects", href: "/projects", icon: FolderKanbanIcon, module: "projects" },
      { title: "Finance", href: "/finance", icon: LandmarkIcon, module: "finance" },
      { title: "Chat", href: "/chat", icon: MessagesSquareIcon, module: "chat" },
      { title: "Calls", href: "/calls", icon: VideoIcon, module: "chat" },
      { title: "Mail", href: "/mail", icon: MailIcon, module: "mail" },
      { title: "Files", href: "/files", icon: FolderOpenIcon, module: "files" },
      { title: "Whiteboard", href: "/whiteboard", icon: PanelsTopLeftIcon, module: "whiteboard" },
      { title: "Team", href: "/team", icon: UsersIcon, module: "team" },
    ],
  },
  {
    label: "System",
    items: [
      { title: "Settings", href: "/settings", icon: SettingsIcon },
      { title: "UI kit", href: "/ui-kit", icon: PaletteIcon },
    ],
  },
]

/** Sidebar for the Productivity mode; everything under /productivity uses it. */
export const productivityNavSections: NavSection[] = [
  {
    label: "Productivity",
    items: [
      { title: "Overview", href: "/productivity", icon: LayoutDashboardIcon },
      { title: "Lead finder", href: "/productivity/lead-finder", icon: RadarIcon, module: "leads" },
    ],
  },
]

export const isProductivityPath = (pathname: string) =>
  pathname === "/productivity" || pathname.startsWith("/productivity/")

export function isNavItemActive(pathname: string, href: string) {
  if (href === "/" || href === "/productivity") return pathname === href
  return pathname === href || pathname.startsWith(`${href}/`)
}

export function findNavItem(pathname: string) {
  return [...navSections, ...productivityNavSections]
    .flatMap((section) => section.items)
    .find((item) => isNavItemActive(pathname, item.href))
}
