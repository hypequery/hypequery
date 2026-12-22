import { draftResourceError, loadDraftResource } from "./draft-resource";
import { readDraftReview, type DraftReview } from "./draft-review";
import { DraftUpdateInputError, readDraftUpdate, type DraftUpdate } from "./draft-update";

// What the review and update pages open with, read on the server as their API
// routes read it, so the route's loading.tsx is the only loading state. A
// failure carries the message the route would answer with.

type Member = { readonly organizationId: string; readonly userId: string };

const failure = async (response: Response, fallback: string) =>
  ((await response.json()) as { error?: string }).error ?? fallback;

/** `GET /api/drafts/:id/review`. */
export async function loadDraftReviewPage(
  member: Member,
  draftId: string,
): Promise<{ review: DraftReview } | { error: string }> {
  const fallback = "Could not load the publication review.";
  const resource = await loadDraftResource(member.organizationId, draftId);
  if (!resource) return { error: "Draft not found." };
  try {
    const review = await readDraftReview(resource);
    if (!review)
      return {
        error:
          "The saved draft or Production version could not be verified. Reload before publishing.",
      };
    return { review: JSON.parse(JSON.stringify(review)) as DraftReview };
  } catch (error) {
    return { error: await failure(draftResourceError(error, "review the draft"), fallback) };
  }
}

/** `GET /api/drafts/:id/update`. */
export async function loadDraftUpdatePage(
  member: Member,
  draftId: string,
): Promise<{ update: DraftUpdate } | { error: string }> {
  const resource = await loadDraftResource(member.organizationId, draftId);
  if (!resource) return { error: "Draft not found." };
  try {
    const { update } = await readDraftUpdate({ ...resource, userId: member.userId });
    return { update: JSON.parse(JSON.stringify(update)) as DraftUpdate };
  } catch (error) {
    if (error instanceof DraftUpdateInputError) return { error: error.message };
    return {
      error: await failure(
        draftResourceError(error, "update the draft base"),
        "Could not load the draft update.",
      ),
    };
  }
}
