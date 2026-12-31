import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { memberContract, type Narrowed } from "@/lib/dataset-access/member";
import { readActiveDeploymentContract, type ActiveDeploymentContract } from "./active-contract";

/** The live release as one member may see it: without datasets limited to groups they aren't in. */
export type MemberContract = Narrowed<ActiveDeploymentContract>;

export async function readMemberContract(
  member: { readonly projectId: string; readonly userId: string },
  target: ProtocolDeploymentReleaseTarget,
): Promise<MemberContract | undefined> {
  return memberContract(member, await readActiveDeploymentContract(target));
}
