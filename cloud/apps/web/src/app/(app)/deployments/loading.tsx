import { WorkspaceHeaderLoading } from "@/components/app/workspace-header";
import { PageContent } from "@/components/ui/page-section";
import { Skeleton } from "@/components/ui/skeleton";
import { TableSkeleton } from "@/components/ui/table";

/**
 * Releases, Drafts or a version as each will arrive: its title and actions,
 * then the table, on the page as the real one is. The Deployments sidebar is
 * the layout's, so it stays put.
 */
export default function DeploymentsLoading() {
  return (
    <PageContent role="status" aria-busy="true" aria-label="Loading deployments">
      <WorkspaceHeaderLoading />
      <div className="space-y-4">
        <div aria-hidden className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1 basis-56 space-y-2">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-3 w-72 max-w-full" />
          </div>
          <Skeleton className="h-8 w-32" />
        </div>
        <div aria-hidden className="flex gap-1">
          <Skeleton className="h-8 w-32" />
          <Skeleton className="h-8 w-40" />
        </div>
        <TableSkeleton columns={4} rows={6} />
      </div>
    </PageContent>
  );
}
