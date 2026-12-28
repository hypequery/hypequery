import { z } from "zod";
import {
  authorizeDraftResource,
  draftResourceError,
  type DraftParams,
} from "@/lib/deployments/draft-resource";
import {
  applyDraftUpdate,
  DraftUpdateInputError,
  readDraftUpdate,
} from "@/lib/deployments/draft-update";
import { readJson } from "@/lib/http/bounded-body";
import { SHA256_HEX } from "@/lib/id-patterns";
import { json } from "@/lib/http/json";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const identity = z.string().regex(SHA256_HEX).nullable();
const schema = z
  .object({
    action: z.enum(["preview", "apply"]),
    expectedRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    expectedBaseRevision: identity,
    expectedPublishedRevision: identity,
    expectedReleaseIdentity: identity,
    resolutions: z.record(z.string().max(8192), z.enum(["draft", "published"])),
  })
  .strict();
const failure = (error: unknown) =>
  error instanceof DraftUpdateInputError
    ? json({ error: error.message }, 409)
    : draftResourceError(error, "update the draft base");

export async function GET(request: Request, { params }: DraftParams) {
  const { draftId } = await params;
  const auth = await authorizeDraftResource(request, draftId, false);
  if (auth.response) return auth.response;
  try {
    return json({ update: (await readDraftUpdate(auth)).update });
  } catch (error) {
    return failure(error);
  }
}

/** Preview and apply always recompute from stored state; no client contract accepted. */
export async function POST(request: Request, { params }: DraftParams) {
  const { draftId } = await params;
  const auth = await authorizeDraftResource(request, draftId, true);
  if (auth.response) return auth.response;
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success)
    return json({ error: "Enter the update generation and conflict choices." }, 400);
  try {
    const { update } = await readDraftUpdate(auth, parsed.data.resolutions);
    if (
      update.workingRevision !== parsed.data.expectedRevision ||
      update.baseRevision !== parsed.data.expectedBaseRevision ||
      update.publishedRevision !== parsed.data.expectedPublishedRevision ||
      update.latestReleaseIdentity !== parsed.data.expectedReleaseIdentity
    )
      return json(
        { error: "This draft or Production changed. Reload the update before continuing." },
        409,
      );
    if (parsed.data.action === "preview") return json({ update });
    if (!update.canApply)
      return json(
        { error: "Resolve every conflict and validation error before applying.", update },
        422,
      );
    const result = await applyDraftUpdate(auth, update);
    return json({
      draft: {
        id: draftId,
        baseRevision: update.publishedRevision,
        latestReleaseIdentity: null,
        ...result,
      },
    });
  } catch (error) {
    return failure(error);
  }
}
