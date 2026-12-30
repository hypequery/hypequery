import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import {
  contractCustomerScope,
  unsettledCustomerScope,
} from "@/lib/customer-access/contract-customer-scope";
import { readProjectTables } from "@/lib/customer-access/project-tables-store";
import { readSharedDatasets } from "@/lib/customer-access/shared-datasets-store";
import { customerAccessDone, type CustomerAccessMode } from "./access-mode";
import { readCustomerAccess } from "./store";

/**
 * Whether a project's Customer access is done, read live: the mode
 * recorded in step 2, and step 1 against the current release, so a release
 * that adds an unscoped customer column brings the badge back.
 */
export async function readCustomerAccessStatus(
  projectId: string,
  target: ProtocolDeploymentReleaseTarget,
): Promise<{
  readonly mode: CustomerAccessMode | null;
  readonly live: boolean;
  readonly unsettled: number;
  readonly done: boolean;
}> {
  const [access, active, shared, scanned] = await Promise.all([
    readCustomerAccess(projectId),
    readActiveDeploymentContract(target),
    readSharedDatasets(projectId),
    readProjectTables(projectId),
  ]);
  const unsettled = active
    ? unsettledCustomerScope(contractCustomerScope(active.deployment, shared, scanned)).length
    : 0;
  const live = active !== undefined;
  return {
    mode: access.mode,
    live,
    unsettled,
    done: customerAccessDone({ mode: access.mode, scopeSettled: live && unsettled === 0 }),
  };
}
