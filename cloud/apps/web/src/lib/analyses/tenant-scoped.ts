import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";

/**
 * A dataset that needs a tenant. A member never names one; a member who may read
 * across customers queries every customer at once (decision 0022).
 */
export function tenantScoped(deployment: ProtocolDeploymentContractAnyVersion, dataset: string) {
  const found = deployment.datasets.find((candidate) => String(candidate.name) === dataset);
  return found?.tenant.kind === "required" || found?.endpoint?.tenant.kind === "required";
}
