"use client";
import { useSearchParams } from "next/navigation";
import { WorkspaceHeaderLoading } from "@/components/app/workspace-header";
import { DraftChatSkeleton } from "@/components/semantic-draft/draft-content-skeleton";
import { PublishedChatSkeleton } from "@/components/assistant/published/published-chat-skeleton";

/**
 * A draft's chat, or Production's chat, as each will arrive. Production's
 * sidebar is the chat route's own and stays as it is (hidden on a draft).
 */
export default function Loading() {
  const query = useSearchParams();
  return (
    <>
      <WorkspaceHeaderLoading />
      {query.get("draft") ? (
        <DraftChatSkeleton />
      ) : (
        <PublishedChatSkeleton thread={Boolean(query.get("thread"))} />
      )}
    </>
  );
}
