import {
  authorizeDraftResource,
  draftResourceError,
  type DraftParams,
} from "@/lib/deployments/draft-resource";
import { readDraftConsumerImpact } from "@/lib/deployments/impact/draft-impact";
import { json } from "@/lib/http/json";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: Request, { params }: DraftParams) {
  const { draftId } = await params;
  const auth = await authorizeDraftResource(request, draftId, false);
  if (auth.response) return auth.response;
  const query = new URL(request.url).searchParams;
  // Empty for a draft with no staged release yet (its checks haven't passed):
  // usage is then matched against its working model.
  const release = query.get("releaseIdentity") ?? "";
  const revision = query.get("publishedRevision");
  const moved = () => json({ error: "Models changed. Reload the review to check usage." }, 409);
  if (
    !revision ||
    release !== (auth.named.latestReleaseIdentity ?? "") ||
    revision !== auth.target.project.currentRevision
  )
    return moved();
  try {
    const impact = await readDraftConsumerImpact(
      auth.target.project.id,
      auth.target.target,
      auth.named,
      new Date(),
      auth.userId,
    );
    if (
      !impact ||
      (impact.releaseIdentity ?? "") !== release ||
      impact.publishedRevision !== revision
    )
      return moved();
    return json({ impact });
  } catch (error) {
    return draftResourceError(error, "load consumer usage");
  }
}
