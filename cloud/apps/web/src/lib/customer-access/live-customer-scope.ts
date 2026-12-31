import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { contractCustomerScope, type DatasetCustomerScope } from "./contract-customer-scope";
import { readProjectTables } from "./project-tables-store";

/** Each live dataset's customer scope; null before the first release. */
export async function readLiveCustomerScope(
  projectId: string,
  target: ProtocolDeploymentReleaseTarget,
): Promise<DatasetCustomerScope[] | null> {
  const [active, scanned] = await Promise.all([
    readActiveDeploymentContract(target),
    readProjectTables(projectId),
  ]);
  return active ? contractCustomerScope(active.deployment, scanned) : null;
}
