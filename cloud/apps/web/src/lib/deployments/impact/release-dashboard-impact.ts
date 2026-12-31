import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { readPublishedDeploymentContract } from "@/lib/control-plane/active-contract";
import { readVerifiedStoredDeploymentRelease } from "@/lib/control-plane/postgres";
import { listDashboardDocuments } from "@/lib/dashboards/store";
import { dashboardsBrokenBy, type DashboardBreakage } from "./dashboard-impact";

/**
 * What making one stored release live would break on the project's
 * dashboards: "Make live" on Deployments and "Roll back" ask before
 * they activate, as the draft review does before a publish. Undefined when
 * the release isn't this project's, or nothing is live to compare with.
 */
export async function readReleaseDashboardBreakage(input: {
  readonly projectId: string;
  readonly target: ProtocolDeploymentReleaseTarget;
  readonly releaseIdentity: string;
  readonly viewerUserId: string;
}): Promise<DashboardBreakage | undefined> {
  const [stored, published] = await Promise.all([
    readVerifiedStoredDeploymentRelease(input.releaseIdentity),
    readPublishedDeploymentContract(input.target),
  ]);
  if (!stored || stored.projectId !== input.projectId || !published) return undefined;
  const dashboards = await listDashboardDocuments({
    projectId: input.projectId,
    userId: input.viewerUserId,
  });
  return dashboardsBrokenBy(
    dashboards,
    published.deployment,
    stored.bundle.contract,
    input.viewerUserId,
  );
}
