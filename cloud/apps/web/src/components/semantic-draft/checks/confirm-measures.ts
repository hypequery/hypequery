import { draftJson } from "@/lib/semantic-draft/client/fetch";

/**
 * Records a member's confirmation of each measure for publishing: "Accept as
 * unverified" at the end of setup, and "Looks right" in the review queue.
 */
export async function confirmMeasures(
  draftId: string,
  items: readonly { readonly dataset: string; readonly measure: string }[],
  failure = "Could not accept these measures.",
  /** False for "Accept as unverified", which stays unverified even for an Owner or Admin. */
  asVerified = true,
) {
  for (const item of items) {
    // Each confirmation moves the revision on, so read the current one first.
    const { revision } = await draftJson<{ revision: number }>("/api/semantic-draft", {
      draftId,
      fallback: "Could not load the draft.",
    });
    await draftJson("/api/semantic-draft/measure-confirmations", {
      draftId,
      json: {
        expectedWorkingRevision: revision,
        dataset: item.dataset,
        measure: item.measure,
        confirmed: true,
        asVerified,
      },
      fallback: failure,
    });
  }
}
