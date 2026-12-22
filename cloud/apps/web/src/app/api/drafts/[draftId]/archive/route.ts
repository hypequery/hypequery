import {
  authorizeDraftResource,
  draftResourceError,
  type DraftParams,
} from "@/lib/deployments/draft-resource";
import { readArchivedDraft } from "@/lib/deployments/draft-archive";
import { json } from "@/lib/http/json";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request: Request, { params }: DraftParams) {
  const { draftId } = await params;
  const auth = await authorizeDraftResource(request, draftId, false);
  if (auth.response) return auth.response;
  try {
    return json({ archive: await readArchivedDraft(auth) });
  } catch (error) {
    return draftResourceError(error, "read the archived draft");
  }
}
