import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { readMemberContract } from "@/lib/control-plane/member-contract";
import { seesEveryDataset } from "@/lib/dataset-access/member";

/**
 * What a member sees of request history when some datasets are closed to them
 * (`lib/dataset-access`): requests on the datasets they may use, without the
 * query or the failure's detail, which can hold a closed dataset's fields and
 * values through a join. Requests that name no dataset are left out too, as
 * their path may. Null when every dataset is open.
 */
export async function requestLogDatasetScope(
  member: { readonly projectId: string; readonly userId: string },
  target: ProtocolDeploymentReleaseTarget,
): Promise<{ readonly openDatasets: readonly string[]; readonly includeDetail: false } | null> {
  if (await seesEveryDataset(member.projectId, member.userId)) return null;
  const active = await readMemberContract(member, target);
  return {
    openDatasets: (active?.deployment.datasets ?? []).map((dataset) => String(dataset.name)),
    includeDetail: false,
  };
}
