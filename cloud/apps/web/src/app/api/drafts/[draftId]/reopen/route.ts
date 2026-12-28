import { z } from "zod";
import {
  authorizeDraftResource,
  draftResourceError,
  type DraftParams,
} from "@/lib/deployments/draft-resource";
import { readJson } from "@/lib/http/bounded-body";
import { SHA256_HEX } from "@/lib/id-patterns";
import { reopenArchivedDraft } from "@/lib/deployments/draft-archive";
import { json } from "@/lib/http/json";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const identity = z.string().regex(SHA256_HEX);
const schema = z
  .object({ expectedBaseRevision: identity, expectedReleaseIdentity: identity })
  .strict();
export async function POST(request: Request, { params }: DraftParams) {
  const { draftId } = await params;
  const auth = await authorizeDraftResource(request, draftId, true);
  if (auth.response) return auth.response;
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success)
    return json({ error: "Reload the archived draft before reopening it." }, 400);
  try {
    return json({ draft: await reopenArchivedDraft(auth, parsed.data) });
  } catch (error) {
    return draftResourceError(error, "reopen the draft");
  }
}
