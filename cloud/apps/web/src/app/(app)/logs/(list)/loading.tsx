import { WorkspaceHeaderLoading } from "@/components/app/workspace-header";
import { Skeleton } from "@/components/ui/skeleton";
import { TableSkeleton } from "@/components/ui/table";

/** Logs as they will arrive: the request summary, the filters and the requests table. */
export default function LogsLoading() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading logs" className="min-h-full">
      <WorkspaceHeaderLoading />
      <div
        aria-hidden
        className="grid divide-y divide-border border-b border-border sm:grid-cols-2 sm:divide-x sm:divide-y-0 xl:grid-cols-5"
      >
        {Array.from({ length: 5 }, (_, metric) => (
          <div key={metric} className="space-y-2 px-4 py-3.5">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-5 w-16" />
          </div>
        ))}
      </div>
      <div aria-hidden className="mt-3 flex flex-col gap-2 px-3 lg:flex-row lg:items-center">
        <Skeleton className="h-8 min-w-0 flex-1 rounded-md lg:max-w-sm" />
        <div className="flex flex-wrap items-center gap-2 lg:ml-auto">
          {["w-32", "w-36", "w-40", "w-32", "w-40"].map((width, filter) => (
            <Skeleton key={filter} className={`h-8 ${width} rounded-md`} />
          ))}
          <Skeleton className="h-7 w-24 rounded-md" />
        </div>
      </div>
      <TableSkeleton columns={5} rows={10} className="mt-3" />
    </div>
  );
}
