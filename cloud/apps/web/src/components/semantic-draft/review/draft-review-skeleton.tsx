import { Skeleton } from "@/components/ui/skeleton";
import { TableSkeleton } from "@/components/ui/table";
import { DATASET_PAGE_PADDING_X } from "@/components/datasets/data-model-layout";
import { cn } from "@/lib/utils";

/** Match the review's summary, change list and property comparison while loading. */
export function DraftReviewSkeleton() {
  return (
    <div role="status" aria-label="Loading publication review" aria-busy="true" className="min-w-0">
      <div className={cn("border-b border-border pt-2 pb-4", DATASET_PAGE_PADDING_X)}>
        <div className="flex flex-wrap gap-2">
          {[0, 1, 2, 3].map((item) => (
            <Skeleton key={item} className="h-6 w-20 rounded-full" />
          ))}
        </div>
      </div>
      <div className="grid min-w-0 lg:grid-cols-[280px_minmax(0,1fr)]">
        <div className="space-y-1 border-b border-border p-2 lg:border-r lg:border-b-0">
          <div className="px-3 py-3">
            <Skeleton className="h-3 w-24" />
          </div>
          {[0, 1, 2].map((item) => (
            <Skeleton key={item} className="h-12 w-full" />
          ))}
        </div>
        <div className="min-w-0 space-y-2.5 p-3">
          <Skeleton className="h-8 w-48 max-w-full" />
          <Skeleton className="h-10 w-40" />
          <TableSkeleton columns={3} rows={7} />
        </div>
      </div>
    </div>
  );
}
