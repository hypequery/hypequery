import { z } from "zod";
import {
  authorizeDraftResource,
  draftResourceError,
  type DraftParams,
} from "@/lib/deployments/draft-resource";
import { readJson } from "@/lib/http/bounded-body";
import { SHA256_HEX } from "@/lib/id-patterns";
import { readDraftReview } from "@/lib/deployments/draft-review";
import { refreshCodeDraftBase } from "@/lib/deployments/code-draft-base";
import { json } from "@/lib/http/json";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const identity = z.string().regex(SHA256_HEX);
const schema = z
  .object({
    expectedBaseRevision: identity.nullable(),
    expectedPublishedRevision: identity.nullable(),
    expectedReleaseIdentity: identity,
  })
  .strict();
const conflict = () =>
  json({ error: "This draft or Production changed. Reload and review the update again." }, 409);

/** Explicitly acknowledge the reviewed upload against current Production; never merge source. */
export async function POST(request: Request, { params }: DraftParams) {
  const { draftId } = await params;
  const auth = await authorizeDraftResource(request, draftId, true);
  if (auth.response) return auth.response;
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success)
    return json({ error: "Enter the reviewed draft and Production identities." }, 400);
  if (auth.named.source !== "code" || auth.named.archivedAt)
    return json({ error: "Only active code drafts can refresh their base here." }, 409);
  try {
    const review = await readDraftReview(auth);
    if (
      !review ||
      review.archived ||
      review.baseRevision !== parsed.data.expectedBaseRevision ||
      review.expectedRevision !== parsed.data.expectedPublishedRevision ||
      review.releaseIdentity !== parsed.data.expectedReleaseIdentity
    )
      return conflict();
    const updated = await refreshCodeDraftBase({
      ...parsed.data,
      organizationId: auth.context.organization.id,
      projectId: auth.target.project.id,
      draftId,
    });
    if (!updated) return conflict();
    return json({
      draft: {
        id: draftId,
        baseRevision: parsed.data.expectedPublishedRevision,
        latestReleaseIdentity: parsed.data.expectedReleaseIdentity,
      },
    });
  } catch (error) {
    return draftResourceError(error, "refresh the code draft base");
  }
}
