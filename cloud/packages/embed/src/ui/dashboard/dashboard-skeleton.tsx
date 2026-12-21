import type { ReactNode } from "react";
import { Skeleton } from "../skeleton";

/**
 * A dashboard taking shape: header, filter chips, and a row of tiles. Laid
 * out by its own width, so it fits the page and the chat's side pane.
 */
export function DashboardSkeleton({
  label = "Loading dashboard",
  header,
}: {
  label?: string;
  /** Shown in place of the title placeholder, e.g. what the assistant is doing. */
  header?: ReactNode;
}) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-4 sm:px-6">
        {header ?? (
          <>
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-4 w-40" />
          </>
        )}
      </div>
      <div className="@container min-h-0 flex-1 space-y-4 overflow-hidden px-4 py-4 sm:px-6">
        <div className="flex gap-2">
          <Skeleton className="h-7 w-40" />
          <Skeleton className="h-7 w-32" />
        </div>
        <div className="grid grid-cols-1 gap-3 @lg:grid-cols-2 @3xl:grid-cols-4">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-28 rounded-xl" />
          ))}
          <Skeleton className="h-72 rounded-xl @lg:col-span-2" />
          <Skeleton className="h-72 rounded-xl @lg:col-span-2" />
        </div>
      </div>
    </div>
  );
}
