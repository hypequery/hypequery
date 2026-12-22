import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { GateIssue, GateResult } from "@/lib/semantic-draft/checks/gate-types";
import type { MeasureReferences } from "@/lib/semantic-draft/edits/measure-edit";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { errorOf } from "./fetch";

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
  fetcher: typeof fetch = fetch,
): Promise<DraftState> {
  const response = await fetcher(`/api/drafts/${encodeURIComponent(state.deploymentDraftId)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ contract, expectedRevision }),
  });
  if (!response.ok)
    throw Object.assign(new Error(await errorOf(response, "Could not save the dataset changes.")), {
      status: response.status,
    });
  const { draft } = (await response.json()) as {
    draft: {
      contract: ProtocolDeploymentContractAnyVersion;
      revision: number;
      draftIdentity: string;
      gates: GateResult[];
    };
  };
  return {
    ...state,
    draft: draft.contract,
    revision: draft.revision,
    draftIdentity: draft.draftIdentity,
    gates: draft.gates,
  };
}
