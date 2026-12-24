import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export function DraftReviewSkeleton({ label = "Loading review" }: { label?: string }) {
  return (
    <div role="status" aria-label={label} aria-busy="true" className="min-w-0 space-y-4">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-4 w-56 max-w-full" />
      <div aria-hidden="true" className="overflow-hidden border-y border-border">
        <div className="flex gap-3 border-b border-border p-4">
          <Skeleton className="h-5 w-24" />
          <Skeleton className="h-5 w-20" />
        </div>
        {[0, 1, 2].map((row) => (
          <div key={row} className="space-y-3 border-b border-border p-4 last:border-b-0">
            <Skeleton className="h-4 w-40 max-w-full" />
            <div className="grid gap-3 sm:grid-cols-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The chat while it loads: a couple of turns, then the composer. */
export function DraftChatSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading chat"
      aria-busy="true"
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <span className="sr-only">Loading chat</span>
      <div
        aria-hidden="true"
        className="mx-auto flex w-full max-w-[860px] flex-1 flex-col gap-[22px] px-4 pt-7 sm:px-8"
      >
        {[0, 1].map((turn) => (
          <div key={turn} className="flex flex-col gap-[22px]">
            <Skeleton
              className={cn("h-11 self-end rounded-[14px_14px_4px_14px]", turn ? "w-48" : "w-64")}
            />
            <div className="flex max-w-[680px] gap-3">
              <Skeleton className="size-7 rounded-full" />
              <div className="flex flex-1 flex-col gap-2 pt-1.5">
                <Skeleton className="h-3.5 w-11/12" />
                <Skeleton className="h-3.5 w-4/5" />
                {turn ? null : <Skeleton className="h-3.5 w-3/5" />}
              </div>
            </div>
          </div>
        ))}
      </div>
      <div aria-hidden="true" className="mx-auto w-full max-w-[860px] px-4 pb-5 sm:px-8">
        <div className="flex flex-col gap-3 rounded-[14px] border border-border-strong bg-card px-3 py-2.5">
          <Skeleton className="h-4 w-1/2" />
          <div className="flex items-center gap-2 pt-3">
            <Skeleton className="h-6 w-24 rounded-md" />
            <Skeleton className="h-6 w-16 rounded-md" />
            <Skeleton className="ml-auto size-8 rounded-lg" />
          </div>
        </div>
      </div>
    </div>
  );
}
