import { z } from "zod";
import { readJson } from "@/lib/http/bounded-body";
import { SHA256_HEX } from "@/lib/id-patterns";
import { readVerifiedStoredDeploymentRelease } from "@/lib/control-plane/postgres";
import { ensureCodeDraftChecks } from "@/lib/deployments/code-draft-check-store";
import {
  authorizeDraftResource,
  draftResourceError,
  type DraftParams,
} from "@/lib/deployments/draft-resource";
import { json } from "@/lib/http/json";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Discovery, grain and measure checks each run under their own deadline (about 45 s together).
export const maxDuration = 60;

const input = z
  .object({
    releaseIdentity: z.string().regex(SHA256_HEX),
    rerun: z.boolean().optional(),
  })
  .strict();

/** Runs the app's number checks on a code draft's saved release; the app's drafts run them in setup. */
export async function POST(request: Request, { params }: DraftParams) {
  const { draftId } = await params;
  const auth = await authorizeDraftResource(request, draftId, true);
  if (auth.response) return auth.response;
  const parsed = input.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Name the saved release to check." }, 400);
  if (auth.named.source !== "code")
    return json({ error: "Chat drafts run their number checks during setup." }, 400);
  if (auth.named.latestReleaseIdentity !== parsed.data.releaseIdentity)
    return json({ error: "This draft was deployed again since you loaded it. Reload." }, 409);
  try {
    const saved = await readVerifiedStoredDeploymentRelease(parsed.data.releaseIdentity);
    if (!saved || saved.projectId !== auth.target.project.id)
      return json({ error: "The saved draft could not be verified. Reload." }, 409);
    const checks = await ensureCodeDraftChecks({
      target: auth.target.target,
      projectId: auth.target.project.id,
      releaseIdentity: parsed.data.releaseIdentity,
      contract: saved.bundle.contract,
      rerun: parsed.data.rerun,
    });
    return json({ checks });
  } catch (error) {
    return draftResourceError(error, "check this draft's numbers");
  }
}
