import { RiFileList2Line as ScrollText } from "@remixicon/react";
import { EmptyReleaseState } from "@/components/deployments/empty-release-state";
import type { GitHubActionsDeploymentTarget } from "@/lib/deployments/github-actions";

/** Why the request list is empty, and what would fill it. */
export function RequestLogEmpty({
  narrowed,
  timeRange,
  hasActiveDeployment,
  connectionConfigured,
  canDeploy,
  target,
}: {
  /** The address filters by more than the time range. */
  narrowed: boolean;
  timeRange: string;
  hasActiveDeployment: boolean;
  connectionConfigured: boolean;
  canDeploy: boolean;
  target: GitHubActionsDeploymentTarget;
}) {
  if (!hasActiveDeployment)
    return (
      <EmptyReleaseState icon={ScrollText} target={target} canDeploy={canDeploy} className="py-2" />
    );
  if (!connectionConfigured) return "Connect ClickHouse to execute APIs and collect request logs.";
  if (narrowed) return "No requests match these filters.";
  return `No requests in the last ${timeRange}. API and MCP calls appear here as they are made.`;
}
