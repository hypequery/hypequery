import { Skeleton } from "@/components/ui/skeleton";
import { TableSkeleton } from "@/components/ui/table";

export function DraftUpdateSkeleton() {
  return (
    <div role="status" aria-label="Loading draft update" aria-busy="true" className="space-y-3">
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-5 w-56 max-w-full" />
      <TableSkeleton columns={3} rows={6} />
    </div>
  );
}
