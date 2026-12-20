import Link from "next/link"
import { cookies } from "next/headers"

import { WaChatList } from "@/components/whatsapp/wa-chat-list"
import { requireTeamUser } from "@/lib/auth/dal"
import { hasSavedLogin } from "@/lib/whatsapp/client"
import { listChats, waAccountsFor } from "@/lib/whatsapp/store"

/** WhatsApp chats for the linked accounts this user may use. The list stays mounted while moving between chats. */
export default async function WhatsAppLayout({ children }: LayoutProps<"/chat/whatsapp">) {
  const user = await requireTeamUser()
  const accounts = (await waAccountsFor(user)).filter((a) => hasSavedLogin(a.id))
  if (accounts.length === 0) {
    return (
      <section className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
        <p className="text-sm font-medium">No WhatsApp linked yet.</p>
        <p className="max-w-sm text-sm text-muted-foreground">
          <Link href="/settings/whatsapp" className="link">
            Link WhatsApp in Settings
          </Link>{" "}
          to read and reply here.
        </p>
      </section>
    )
  }
  const chats = Object.fromEntries(await Promise.all(accounts.map(async (a) => [a.id, await listChats(a.id)] as const)))
  const saved = (await cookies()).get("wa_account")?.value ?? null
  return (
    <div data-full-bleed className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[19rem_minmax(0,1fr)]">
      <WaChatList accounts={accounts} initialChats={chats} savedAccountId={saved} />
      {children}
    </div>
  )
}
