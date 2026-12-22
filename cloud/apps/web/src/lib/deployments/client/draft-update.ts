import type { DraftUpdate } from "@/lib/deployments/draft-update";
import type { DraftMergeChoice } from "@/lib/semantic-draft/review/merge";
import { errorOf } from "../../semantic-draft/client/fetch";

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
  fetcher: typeof fetch = fetch,
) {
  const response = await fetcher(`/api/drafts/${encodeURIComponent(update.draftId)}/update`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(draftUpdateRequest(update, action, resolutions)),
  });
  if (!response.ok)
    throw Object.assign(new Error(await errorOf(response, "Could not update the draft.")), {
      status: response.status,
    });
  return response.json() as Promise<{ update?: DraftUpdate }>;
}
