import { draftFetch, errorOf } from "@/lib/semantic-draft/client/fetch";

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
    const current = await draftFetch(draftId, "/api/semantic-draft", { cache: "no-store" });
    if (!current.ok) throw new Error(await errorOf(current, "Could not load the draft."));
    const { revision } = (await current.json()) as { revision: number };
    const response = await draftFetch(draftId, "/api/semantic-draft/measure-confirmations", {
      method: "POST",
      json: {
        expectedWorkingRevision: revision,
        dataset: item.dataset,
        measure: item.measure,
        confirmed: true,
        asVerified,
      },
    });
    if (!response.ok) throw new Error(await errorOf(response, failure));
  }
}
