"use client";
import { usePathname } from "next/navigation";
import { MODEL_SIDEBAR_KEY } from "@/lib/client/workspace-sidebars";
import { WorkspaceHeaderLoading } from "@/components/app/workspace-header";
import { SidebarNavigation } from "@/components/ui/content-sidebar";
import { ResizableSidebar } from "@/components/ui/resizable-sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { TableSkeleton } from "@/components/ui/table";
import { modelPaneClass } from "./data-model-layout";
import { DATA_MODEL_PATH } from "./use-model-navigation";

/**
 * The Data model while it loads, laid out as it opens: the sidebar tree
 * beside the first dataset's Measures, sitting on the page with no card
 * around it.
 */
export function DataModelSkeleton() {
  // As the loaded sidebar: on the Data model's own route it never collapses.
  const ownRoute = usePathname() === DATA_MODEL_PATH;
  return (
    <div
      role="status"
      aria-label="Loading data model"
      aria-busy="true"
      className="flex min-h-0 flex-1 flex-col overflow-hidden [&_*]:motion-reduce:animate-none"
    >
      <WorkspaceHeaderLoading />
      <span className="sr-only">Loading data model…</span>
      <div aria-hidden="true" className="flex min-h-0 flex-1 flex-col md:flex-row">
        <ResizableSidebar
          storageKey={MODEL_SIDEBAR_KEY}
          label="Data model sidebar"
          collapsible={!ownRoute}
        >
          <SidebarNavigation label="Data model" items={[]} loading className="min-h-0 flex-1" />
        </ResizableSidebar>
        <div className={modelPaneClass("scroll")}>
          <div className="flex flex-col gap-3">
            <Skeleton className="h-5 w-28" />
            <Skeleton className="h-9 w-72 max-w-[65%] rounded-md" />
            <TableSkeleton columns={7} rows={10} containerClassName="min-h-0 overflow-hidden" />
          </div>
        </div>
      </div>
    </div>
  );
}
