import { z } from "zod";
import {
  authorizeDraftResource,
  draftResourceError,
  type DraftParams,
} from "@/lib/deployments/draft-resource";
import { readJson } from "@/lib/http/bounded-body";
import { SHA256_HEX } from "@/lib/id-patterns";
import { json } from "@/lib/http/json";
import { saveOutcomeResponse, saveWorkingDraft } from "@/lib/semantic-draft/save";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;
const saveSchema = z
  .object({
    expectedRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    expectedDraftIdentity: z.string().regex(SHA256_HEX),
  })
  .strict();

export async function POST(request: Request, { params }: DraftParams) {
  const { draftId } = await params;
  const auth = await authorizeDraftResource(request, draftId, true);
  if (auth.response) return auth.response;
  const parsed = saveSchema.safeParse(await readJson(request));
  if (!parsed.success)
    return json({ error: "Enter the reviewed draft identity and working revision." }, 400);
  try {
    return saveOutcomeResponse(
      await saveWorkingDraft({
        target: auth.target,
        draftId,
        userId: auth.userId,
        organizationId: auth.context.organization.id,
        role: auth.context.membership.role,
        ...parsed.data,
      }),
    );
  } catch (error) {
    return draftResourceError(error, "save the draft");
  }
}
