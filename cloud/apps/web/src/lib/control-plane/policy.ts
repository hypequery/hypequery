import type { DeploymentControlPlaneAction } from "@hypequery/deployment";
import { can } from "@/lib/organizations/capabilities";

export function canAccessDeploymentTarget(
  role: string,
  action: DeploymentControlPlaneAction | "submit",
): boolean {
  return action === "read-current-activation" || action === "read-activation-history"
    ? true
    : can(role, "deployment:publish");
}
