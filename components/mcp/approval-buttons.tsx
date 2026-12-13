"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { CheckIcon, XIcon } from "lucide-react"

import { useRealtime } from "@/components/realtime/realtime-provider"
import { Button } from "@/components/ui/button"
import { useToast } from "@/components/ui/toast"
import { answerMcpRequest } from "@/lib/actions/mcp-approvals"

/** Shows new requests as they arrive, without a reload. */
function ApprovalsLive() {
  const router = useRouter()
  useRealtime((event) => {
    if (event.type === "notification" && event.notification.type === "mcp.approval") router.refresh()
  })
  return null
}

function ApprovalButtons({ requestId }: { requestId: string }) {
  const toast = useToast()
  const [pending, startTransition] = React.useTransition()

  const answer = (approve: boolean) =>
    startTransition(async () => {
      const result = await answerMcpRequest(requestId, approve)
      if (!result.ok) toast.add({ type: "error", title: "That didn't work", description: result.error })
      else toast.add({ type: "success", title: approve ? "Approved and done" : "Declined" })
    })

  return (
    <div className="flex gap-2">
      <Button disabled={pending} onClick={() => answer(true)}><CheckIcon data-icon="inline-start" />{pending ? "Working…" : "Approve"}</Button>
      <Button variant="outline" disabled={pending} onClick={() => answer(false)}><XIcon data-icon="inline-start" />Decline</Button>
    </div>
  )
}

export { ApprovalButtons, ApprovalsLive }
