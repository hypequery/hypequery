import type { PublicationSelection } from "@/lib/semantic-draft/eligibility/partial-selection";
import { draftFetch, errorOf } from "../../../lib/semantic-draft/client/fetch";

/** What can go live now while some measures stay held in the draft. */
export type PassingPreview = {
  readonly expectedRevision: string | null;
  readonly draftIdentity: string;
  readonly workingRevision: number;
  readonly selectionIdentity: string | null;
  readonly selection: PublicationSelection;
  readonly canPublish: boolean;
};

/** The measures that are ready, and those held, for a chat draft. */
export async function readPassing(draftId: string): Promise<PassingPreview> {
  const response = await draftFetch(draftId, "/api/semantic-draft/passing", { cache: "no-store" });
  if (!response.ok) throw new Error(await errorOf(response, "Could not check what's ready."));
  return (await response.json()) as PassingPreview;
}

/**
 * Publishes exactly the previewed ready measures: stages that subset as a
 * release, then promotes it. Held measures stay editable in the draft.
 */
export async function publishPassing(draftId: string, preview: PassingPreview) {
  if (!preview.canPublish || !preview.selectionIdentity)
    throw new Error("Nothing in this draft is ready to publish yet.");
  const staged = await draftFetch(draftId, "/api/semantic-draft/passing", {
    method: "POST",
    json: {
      expectedDraftIdentity: preview.draftIdentity,
      expectedSelectionIdentity: preview.selectionIdentity,
      expectedWorkingRevision: preview.workingRevision,
      expectedRevision: preview.expectedRevision,
    },
  });
  if (!staged.ok) throw new Error(await errorOf(staged, "Could not prepare the ready measures."));
  const result = (await staged.json()) as {
    releaseIdentity: string;
    expectedRevision: string | null;
    expectedWorkingRevision: number;
  };
  const response = await draftFetch(draftId, `/api/drafts/${encodeURIComponent(draftId)}/promote`, {
    method: "POST",
    json: result,
  });
  if (!response.ok)
    throw new Error(await errorOf(response, "Could not publish the ready measures."));
}
