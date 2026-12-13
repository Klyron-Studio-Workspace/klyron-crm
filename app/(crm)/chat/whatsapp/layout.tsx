import { notFound } from "next/navigation"

import { WaChatList } from "@/components/whatsapp/wa-chat-list"
import { requireTeamUser } from "@/lib/auth/dal"
import { getWaState } from "@/lib/whatsapp/client"
import { listChats } from "@/lib/whatsapp/store"

/** WhatsApp chats (Owner only). The list stays mounted while moving between chats. */
export default async function WhatsAppLayout({ children }: LayoutProps<"/chat/whatsapp">) {
  const user = await requireTeamUser()
  if (user.role !== "OWNER") notFound()
  const chats = await listChats()
  return (
    <div data-full-bleed className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[19rem_minmax(0,1fr)]">
      <WaChatList initialChats={chats} initialState={getWaState()} />
      {children}
    </div>
  )
}
