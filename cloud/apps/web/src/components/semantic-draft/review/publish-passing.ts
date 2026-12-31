import type { PublicationSelection } from "@/lib/semantic-draft/eligibility/partial-selection";
import type { UnscopedDataset } from "@/lib/customer-access/unscoped-datasets";
import { draftJson } from "@/lib/semantic-draft/client/fetch";

/** What can go live now while some measures stay held in the draft. */
export type PassingPreview = {
  readonly expectedRevision: string | null;
  readonly draftIdentity: string;
  readonly workingRevision: number;
  readonly selectionIdentity: string | null;
  readonly selection: PublicationSelection;
  /** The datasets in the selection that any API key could read in full. */
  readonly unscopedDatasets: readonly UnscopedDataset[];
  readonly canPublish: boolean;
};

/** The measures that are ready, and those held, for a chat draft. */
export const readPassing = (draftId: string) =>
  draftJson<PassingPreview>("/api/semantic-draft/passing", {
    draftId,
    fallback: "Could not check what's ready.",
  });

/**
 * Publishes exactly the previewed ready measures: stages that subset as a
 * release, then promotes it. Held measures stay editable in the draft.
 */
export async function publishPassing(draftId: string, preview: PassingPreview) {
  if (!preview.canPublish || !preview.selectionIdentity)
    throw new Error("Nothing in this draft is ready to publish yet.");
  const { releaseIdentity, expectedRevision, expectedWorkingRevision } = await draftJson<{
    releaseIdentity: string;
    expectedRevision: string | null;
    expectedWorkingRevision: number;
  }>("/api/semantic-draft/passing", {
    draftId,
    json: {
      expectedDraftIdentity: preview.draftIdentity,
      expectedSelectionIdentity: preview.selectionIdentity,
      expectedWorkingRevision: preview.workingRevision,
      expectedRevision: preview.expectedRevision,
    },
    fallback: "Could not prepare the ready measures.",
  });
  await draftJson(`/api/drafts/${encodeURIComponent(draftId)}/promote`, {
    draftId,
    // Only these: promote refuses the other fields staging answers with.
    json: { releaseIdentity, expectedRevision, expectedWorkingRevision },
    fallback: "Could not publish the ready measures.",
  });
}
