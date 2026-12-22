import { z } from "zod";
import {
  authorizeDraftResource,
  draftResourceError,
  type DraftParams,
} from "@/lib/deployments/draft-resource";
import { readBoundedBody } from "@/lib/http/bounded-body";
import { json } from "@/lib/http/json";
import { replayNamedDraft } from "@/lib/deployments/impact/named-draft-replay";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const schema = z
  .object({
    publishedRevision: z.string().min(1).max(128),
    releaseIdentity: z.string().min(1).max(128),
  })
  .strict();
export async function POST(request: Request, { params }: DraftParams) {
  const { draftId } = await params;
  const auth = await authorizeDraftResource(request, draftId, true);
  if (auth.response) return auth.response;
  let body: z.infer<typeof schema>;
  try {
    body = schema.parse(JSON.parse(await readBoundedBody(request, 1024)));
  } catch {
    return json({ error: "Invalid comparison request." }, 400);
  }
  try {
    const outcome = await replayNamedDraft({
      request,
      resource: auth,
      draftId,
      ...body,
      member: { userId: auth.userId },
    });
    if (outcome.status === "not-saved")
      return json({ error: "Prepare a saved staging model before comparing data." }, 409);
    if (outcome.status === "moved")
      return json(
        { error: "The models changed. Reload the impact report before comparing data." },
        409,
      );
    return json({ replay: outcome.replay });
  } catch (error) {
    return draftResourceError(error, "compare draft query results");
  }
}
