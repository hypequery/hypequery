import type {
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import type { AnalysisDocument } from "@/lib/analyses/document";
import { documentDrift, type DocumentDrift } from "@/lib/analyses/drift";
import { memberQueryableDatasets } from "@/lib/analyses/member-query";
import { tenantScoped } from "@/lib/analyses/tenant-scoped";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";

/** Reads the project's live contract; the dashboards handler's, or one already read. */
export type ReadActiveContract = (
  target: ProtocolDeploymentReleaseTarget,
) => Promise<ActiveDeploymentContract | undefined>;

/**
 * What a member would see fail on Published: tiles over removed fields or
 * datasets, tiles over tenant-scoped datasets for a member who can't read
 * across customers (decision 0022), and shared filters no tile's dataset declares.
 */
export async function liveState(
  document: AnalysisDocument,
  target: ProtocolDeploymentReleaseTarget,
  readContract: ReadActiveContract,
  allCustomers: boolean,
): Promise<DocumentDrift> {
  const deployment = (await readContract(target))?.deployment;
  return documentDrift(
    document,
    deployment,
    deployment && new Set(memberQueryableDatasets(deployment, allCustomers)),
  );
}

/** Datasets the document's tiles use that need a tenant, which a member's session never has. */
export function tenantScopedDatasets(
  document: AnalysisDocument,
  deployment: ProtocolDeploymentContractAnyVersion,
) {
  return [
    ...new Set(
      document.tiles.map((tile) => tile.dataset).filter((name) => tenantScoped(deployment, name)),
    ),
  ];
}

/** Why a document's tenant-scoped datasets can't be on an app dashboard, or null. */
export function tenantScopedMessage(scoped: readonly string[]) {
  if (scoped.length === 0) return null;
  const one = scoped.length === 1;
  return `${scoped.map((name) => `"${name}"`).join(", ")} ${one ? "is" : "are"} scoped by tenant, so ${one ? "it" : "they"} can't be shown on a hypequery dashboard.`;
}
