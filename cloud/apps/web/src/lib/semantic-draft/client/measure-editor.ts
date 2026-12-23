import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { GateIssue, GateResult } from "@/lib/semantic-draft/checks/gate-types";
import type { MeasureReferences } from "@/lib/semantic-draft/edits/measure-edit";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { draftJson } from "./fetch";

export type MeasurePreview = {
  ok: boolean;
  error?: string;
  issues?: readonly GateIssue[];
  references?: readonly MeasureReferences[];
  contract?: ProtocolDeploymentContractAnyVersion;
};

export async function saveMeasureChanges(
  state: DraftState,
  contract: ProtocolDeploymentContractAnyVersion,
  expectedRevision: number,
): Promise<DraftState> {
  const { draft } = await draftJson<{
    draft: {
      contract: ProtocolDeploymentContractAnyVersion;
      revision: number;
      draftIdentity: string;
      gates: GateResult[];
    };
  }>(`/api/drafts/${encodeURIComponent(state.deploymentDraftId)}`, {
    method: "PUT",
    json: { contract, expectedRevision },
    fallback: "Could not save the dataset changes.",
  });
  return {
    ...state,
    draft: draft.contract,
    revision: draft.revision,
    draftIdentity: draft.draftIdentity,
    gates: draft.gates,
  };
}
