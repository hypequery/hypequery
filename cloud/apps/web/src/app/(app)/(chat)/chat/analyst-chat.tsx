import { PublishedChat } from "@/components/assistant/published/published-chat";
import { listMyMetricRequests } from "@/lib/assistant/metric-requests";
import { loadPublishedChatProps } from "@/lib/assistant/published-chat-props";
import type { ChatBeside, ChatPageInput } from "./chat-page-input";

/** Chat for members who ask about the data but don't see the model behind it. */
export async function analystChat({
  target,
  role,
  userId,
  beside,
}: ChatPageInput & { readonly beside: ChatBeside }) {
  const [chat, myRequests] = await Promise.all([
    loadPublishedChatProps(target, role, userId),
    // Their requests to the team, with its replies from the Inbox.
    listMyMetricRequests(target.project.id, userId).catch(() => []),
  ]);
  if (!chat)
    return (
      <p role="status" className="p-6 text-base text-muted-foreground">
        Nothing is published yet. Once your team publishes the data model, you can ask about it
        here.
      </p>
    );
  return <PublishedChat {...chat} {...beside} welcome={null} myRequests={myRequests} />;
}
