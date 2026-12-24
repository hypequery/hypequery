import { Skeleton } from "@/components/ui/skeleton";
import { DraftChatSkeleton } from "../../semantic-draft/draft-content-skeleton";

/**
 * Production chat while it loads, laid out as it will arrive beside the chat
 * route's sidebar (which stays as it is): the conversation, or for a new chat
 * the centred heading and composer. Nothing moves when the page replaces it.
 */
export function PublishedChatSkeleton({ thread }: { thread: boolean }) {
  return (
    // An existing chat's turns announce themselves; a new chat's centred layout is announced here.
    <div
      {...(thread ? {} : { role: "status", "aria-label": "Loading chat", "aria-busy": true })}
      className="flex min-h-0 flex-1 flex-col"
    >
      {thread ? null : <span className="sr-only">Loading chat</span>}
      {thread ? (
        <DraftChatSkeleton />
      ) : (
        <div
          aria-hidden="true"
          className="flex min-h-0 flex-1 flex-col justify-center overflow-hidden pb-[12vh]"
        >
          <div className="mx-auto flex w-full max-w-[860px] flex-col items-center gap-3 px-4 pb-6 sm:px-8">
            <Skeleton className="size-9 rounded-lg" />
            <Skeleton className="h-6 w-52" />
          </div>
          <div className="mx-auto w-full max-w-[860px] px-4 sm:px-8">
            <div className="flex h-[88px] flex-col justify-between rounded-[14px] border border-border-strong bg-card px-3 py-2.5">
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="ml-auto size-8 rounded-lg" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
