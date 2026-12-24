import { WorkspaceHeaderLoading } from "@/components/app/workspace-header";
import { DashboardSkeleton } from "@hypequery/embed/internal/dashboard";

/** A dashboard as it will arrive beside the chat route's sidebar, which stays as it is. */
export default function DashboardLoading() {
  return (
    <>
      <WorkspaceHeaderLoading />
      <DashboardSkeleton />
    </>
  );
}
