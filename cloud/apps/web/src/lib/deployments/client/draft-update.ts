import type { DraftUpdate } from "@/lib/deployments/draft-update";
import type { DraftMergeChoice } from "@/lib/semantic-draft/review/merge";
import { draftJson } from "@/lib/semantic-draft/client/fetch";

/** Carry the exact preview generation; never serialize the client candidate. */
export function draftUpdateRequest(
  update: DraftUpdate,
  action: "preview" | "apply",
  resolutions: Readonly<Record<string, DraftMergeChoice>>,
) {
  return {
    action,
    expectedRevision: update.workingRevision,
    expectedBaseRevision: update.baseRevision,
    expectedPublishedRevision: update.publishedRevision,
    expectedReleaseIdentity: update.latestReleaseIdentity,
    resolutions,
  };
}

export async function submitDraftUpdate(
  update: DraftUpdate,
  action: "preview" | "apply",
  resolutions: Readonly<Record<string, DraftMergeChoice>>,
) {
  return draftJson<{ update?: DraftUpdate }>(
    `/api/drafts/${encodeURIComponent(update.draftId)}/update`,
    {
      json: draftUpdateRequest(update, action, resolutions),
      fallback: "Could not update the draft.",
    },
  );
}
