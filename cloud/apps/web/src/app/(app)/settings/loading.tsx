import { WorkspaceHeaderLoading } from "@/components/app/workspace-header";
import { PageContent } from "@/components/ui/page-section";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * A settings section as it will arrive: its title, then rows on the page. The
 * settings sidebar is the layout's, so it stays put around this.
 */
export default function SettingsLoading() {
  return (
    <PageContent role="status" aria-busy="true" aria-label="Loading settings">
      <WorkspaceHeaderLoading />
      <div className="space-y-4">
        <div className="space-y-2">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-3 w-80 max-w-full" />
        </div>
        <div className="divide-y divide-border">
          {Array.from({ length: 4 }, (_, row) => (
            <div key={row} className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1 space-y-1.5">
                <Skeleton className={row % 2 ? "h-3.5 w-28" : "h-3.5 w-36"} />
                <Skeleton className="h-3 w-48 max-w-full" />
              </div>
              <Skeleton className="h-8 w-16" />
            </div>
          ))}
        </div>
      </div>
    </PageContent>
  );
}
