import type { Metadata } from "next"
import { notFound } from "next/navigation"

import { WhatsAppSettings } from "./settings"
import { requireTeamUser } from "@/lib/auth/dal"
import { getOrgSettings } from "@/lib/leads/queries"
import { getWaState } from "@/lib/whatsapp/client"

export const metadata: Metadata = { title: "WhatsApp" }

export default async function WhatsAppSettingsPage() {
  const user = await requireTeamUser()
  if (user.role !== "OWNER") notFound()
  const org = await getOrgSettings()
  return <WhatsAppSettings initialState={getWaState()} aiOn={org.whatsappAiContext} aiConfigured={Boolean(process.env.GROQ_API_KEY)} />
}
