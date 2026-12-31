import type { ReactNode } from "react";
import { headers } from "next/headers";
import type { ThreadListItem } from "@/components/assistant/chat-thread-row";
import { ChatRouteShell } from "@/components/app/chat-route-shell";
import { listPublishedThreads } from "@/lib/assistant/threads";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationContext } from "@/lib/organizations/request-context";
import { retentionDays } from "@/lib/retention/periods";
import { readRetention } from "@/lib/retention/store";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { readManagedBy } from "@/lib/semantic-draft/draft/store";

/**
 * Chat and Dashboards share the chat sidebar for members who can
 * chat, Analysts included: it stays mounted while they move between the two.
 * Code-managed projects have no chat, so their sidebar lists no chats, only
 * Dashboards; the pages themselves check access.
 */
export default async function ChatRouteLayout({ children }: { children: ReactNode }) {
  const requestHeaders = new Headers(await headers());
  const context = await getOrganizationContext(requestHeaders);
  const target = context
    ? await getDefaultDeploymentTarget(context.organization.id, requestHeaders)
    : null;
  if (!context || !target || !can(context.membership.role, "chat:ask"))
    return <ChatRouteShell chat={false}>{children}</ChatRouteShell>;
  const owner = { projectId: target.project.id, userId: context.session.user.id };
  const [managedBy, chatDays, threads] = await Promise.all([
    readManagedBy(target.project.id),
    readRetention(context.organization.id).then(
      (retention) => retentionDays(retention, "chats"),
      (error: unknown) => {
        console.error("Reading the chat retention period failed.", error);
        return undefined;
      },
    ),
    // The sidebar opens with the member's chats; it fetches them again only after a change.
    listPublishedThreads(owner).then(
      (list): { threads: ThreadListItem[]; hasMore: boolean } => ({
        hasMore: list.hasMore,
        threads: list.threads.map((thread) => ({
          ...thread,
          lastActivityAt: thread.lastActivityAt.toISOString(),
          pinnedAt: thread.pinnedAt?.toISOString() ?? null,
        })),
      }),
      (error: unknown) => {
        console.error("Listing assistant threads failed.", error);
        return undefined;
      },
    ),
  ]);
  return (
    <ChatRouteShell
      chat
      chats={managedBy !== "code"}
      published={Boolean(target.project.currentRevision)}
      {...(chatDays === undefined ? {} : { chatDays })}
      {...(threads && managedBy !== "code"
        ? { initialThreads: threads.threads, initialHasMore: threads.hasMore }
        : {})}
    >
      {children}
    </ChatRouteShell>
  );
}
