import { APIS_SIDEBAR_KEY } from "@/lib/client/workspace-sidebars";
import { WorkspaceHeaderLoading } from "@/components/app/workspace-header";
import { SidebarNavigation } from "@/components/ui/content-sidebar";
import { ResizableSidebar } from "@/components/ui/resizable-sidebar";
import { Skeleton } from "@/components/ui/skeleton";

/** The API Explorer as it will arrive: the searchable API sidebar, one API and its playground. */
export default function ApiExplorerLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading APIs"
      className="flex h-full min-h-0 flex-col md:flex-row"
    >
      <WorkspaceHeaderLoading />
      <ResizableSidebar storageKey={APIS_SIDEBAR_KEY} label="API sidebar">
        <div aria-hidden className="flex h-full min-h-0 flex-col">
          <div className="shrink-0 border-b border-border p-3">
            <Skeleton className="h-8 w-full rounded-md" />
          </div>
          <SidebarNavigation label="API endpoints" className="min-h-0 flex-1" items={[]} loading />
        </div>
      </ResizableSidebar>
      <div
        aria-hidden
        className="flex h-full min-h-[38rem] min-w-0 flex-1 flex-col xl:grid xl:grid-cols-[minmax(0,1fr)_22rem]"
      >
        <div className="min-w-0 border-b border-border px-3 py-3 sm:px-4 sm:py-4 xl:border-b-0 xl:border-r">
          <div className="max-w-3xl">
            <div className="flex items-center gap-2">
              <Skeleton className="h-5 w-12" />
              <Skeleton className="h-3.5 w-56 max-w-[60%]" />
            </div>
            <Skeleton className="mt-5 h-6 w-48" />
            <Skeleton className="mt-3 h-3.5 w-96 max-w-full" />
            <div className="mt-6 space-y-3 border-t border-border pt-5">
              <Skeleton className="h-4 w-28" />
              {Array.from({ length: 4 }, (_, row) => (
                <div key={row} className="flex items-center justify-between gap-4">
                  <Skeleton className={row % 2 ? "h-3 w-32" : "h-3 w-40"} />
                  <Skeleton className="h-3 w-16" />
                </div>
              ))}
            </div>
            <Skeleton className="mt-6 h-40 w-full rounded-md" />
          </div>
        </div>
        <div className="px-3 py-3 sm:px-4 sm:py-4">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="mt-5 h-10 w-full rounded-md" />
          <div className="mt-5 space-y-1.5">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-32 w-full rounded-md" />
          </div>
          <Skeleton className="mt-4 h-8 w-24" />
        </div>
      </div>
    </div>
  );
}
