import { DeploymentIntakeError } from "@hypequery/deployment";
import { z } from "zod";

import { readJson } from "@/lib/http/bounded-body";
import { SHA256_HEX } from "@/lib/id-patterns";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { saveOutcomeResponse, saveWorkingDraft } from "@/lib/semantic-draft/save";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Gate 4 runs up to 50 bounded ClickHouse probes.
export const maxDuration = 120;

const saveSchema = z.object({ expectedDraftIdentity: z.string().regex(SHA256_HEX) }).strict();

/**
 * Saves the chat working copy as a draft release served on its staging URL.
 * Nothing is activated: promoting is a separate, explicit step.
 */
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft before saving." }, 400);
  const parsed = saveSchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Enter valid save details." }, 400);

  try {
    return saveOutcomeResponse(
      await saveWorkingDraft({
        target: auth.target,
        draftId: auth.draftId,
        userId: auth.userId,
        organizationId: auth.context.organization.id,
        role: auth.context.membership.role,
        expectedDraftIdentity: parsed.data.expectedDraftIdentity,
      }),
    );
  } catch (error) {
    if (error instanceof DeploymentIntakeError && error.code === "HQ_INTAKE_CONFLICT") {
      return json({ error: error.message }, 409);
    }
    return draftErrorResponse(error, "save the draft");
  }
}
