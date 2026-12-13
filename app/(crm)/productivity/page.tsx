import Link from "next/link"
import { RadarIcon } from "lucide-react"

import { PageHeader } from "@/components/layout/page-header"
import { Card, CardContent, CardDescription, CardTitle } from "@/components/ui/card"
import { can, requireTeamUser } from "@/lib/auth/dal"

export default async function ProductivityPage() {
  const leads = await can(await requireTeamUser(), "leads", "READ")
  return (
    <>
      <PageHeader editorial title="Productivity" description="Tools that help you find and win work." />
      {leads ? (
        <Link href="/productivity/lead-finder" className="max-w-md rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Card className="transition-shadow hover:shadow-md">
            <CardContent className="flex-row items-start gap-4">
              <RadarIcon aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
              <div><CardTitle>Lead finder</CardTitle><CardDescription className="mt-1">Find possible customers, check the drafts, and send the good ones.</CardDescription></div>
            </CardContent>
          </Card>
        </Link>
      ) : (
        <p className="text-sm text-muted-foreground">Nothing to show here yet.</p>
      )}
    </>
  )
}
