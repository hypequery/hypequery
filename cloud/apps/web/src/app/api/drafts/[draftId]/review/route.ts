import {
  authorizeDraftResource,
  draftResourceError,
  type DraftParams,
} from "@/lib/deployments/draft-resource";
import { readDraftReview } from "@/lib/deployments/draft-review";
import { json } from "@/lib/http/json";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: Request, { params }: DraftParams) {
  const { draftId } = await params;
  const auth = await authorizeDraftResource(request, draftId, false);
  if (auth.response) return auth.response;
  try {
    const review = await readDraftReview(auth);
    if (!review)
      return json(
        {
          error:
            "The saved draft or Production version could not be verified. Reload before publishing.",
        },
        409,
      );
    return json({ review });
  } catch (error) {
    return draftResourceError(error, "review the draft");
  }
}
