import type { Metadata } from "next"

import { WhatsAppSettings } from "./settings"
import { requireTeamUser } from "@/lib/auth/dal"
import { getOrgSettings } from "@/lib/leads/queries"
import { canManageAccount, COMPANY_ACCOUNT_ID } from "@/lib/whatsapp/access"
import { waAccountsFor } from "@/lib/whatsapp/store"
import type { WaAccountDTO } from "@/lib/whatsapp/types"

export const metadata: Metadata = { title: "WhatsApp" }

const OFF = { status: "off", qr: null, me: null, error: null } as const

export default async function WhatsAppSettingsPage() {
  const user = await requireTeamUser()
  const [accounts, org] = await Promise.all([waAccountsFor(user), getOrgSettings()])
  // Accounts that were never linked have no row yet; show them as not linked.
  const company: WaAccountDTO = accounts.find((a) => a.kind === "COMPANY") ?? {
    id: COMPANY_ACCOUNT_ID,
    kind: "COMPANY",
    label: "Company WhatsApp",
    phone: null,
    state: OFF,
    canManage: canManageAccount(user, { id: COMPANY_ACCOUNT_ID, kind: "COMPANY", userId: null }),
  }
  const personal: WaAccountDTO = accounts.find((a) => a.kind === "PERSONAL") ?? {
    id: "",
    kind: "PERSONAL",
    label: "Personal WhatsApp",
    phone: null,
    state: OFF,
    canManage: true,
  }
  return (
    <WhatsAppSettings
      company={company}
      personal={personal}
      isOwner={user.role === "OWNER"}
      aiOn={org.whatsappAiContext}
      aiConfigured={Boolean(process.env.GROQ_API_KEY)}
    />
  )
}
