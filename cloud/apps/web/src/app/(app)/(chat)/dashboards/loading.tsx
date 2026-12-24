import { WorkspaceHeaderLoading } from "@/components/app/workspace-header";
import { Skeleton } from "@/components/ui/skeleton";

/** The dashboards as they will arrive beside the chat route's sidebar, which stays as it is. */
export default function DashboardsLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading dashboards"
      className="w-full space-y-5 p-4 sm:px-8 sm:py-6"
    >
      <WorkspaceHeaderLoading />
      <div className="space-y-2">
        <Skeleton className="h-5 w-36" />
        <Skeleton className="h-3.5 w-72 max-w-full" />
      </div>
      <Skeleton className="h-9 w-40" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="overflow-hidden rounded-xl border border-border bg-card">
            <div className="h-[120px] border-b border-border bg-bg-alt" />
            <div className="space-y-2 px-3.5 py-3">
              <Skeleton className="h-3.5 w-2/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
