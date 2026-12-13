import { AiChat } from "@/components/ai/ai-chat"
import { AiChatList } from "@/components/ai/ai-chat-list"

/** Chat list on the left (desktop), conversation on the right. */
function AiWorkspace(props: React.ComponentProps<typeof AiChat>) {
  return (
    <div data-full-bleed className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[16rem_minmax(0,1fr)]">
      <aside aria-label="Your AI chats" className="hidden min-h-0 border-r border-border bg-sidebar md:flex md:flex-col">
        <AiChatList conversations={props.conversations} />
      </aside>
      <AiChat {...props} />
    </div>
  )
}

export { AiWorkspace }
