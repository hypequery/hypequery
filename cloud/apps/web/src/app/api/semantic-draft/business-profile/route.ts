import { z } from "zod";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { readJson } from "@/lib/http/bounded-body";
import { protocolContextToBusinessProfile } from "@/lib/semantic-draft/draft/business-context";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { loadOrCreateDraft, saveBusinessProfile } from "@/lib/semantic-draft/draft/store";
import { businessProfileSchema } from "@/lib/semantic-draft/documents/documents";

export const dynamic = "force-dynamic";
const edit = z
  .object({ revision: z.number().int().nonnegative(), profile: businessProfileSchema })
  .strict();

/** The Published documents: the live release's business context, as Production chat reads it. */
export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false);
  if (auth.response) return auth.response;
  try {
    const live = await readActiveDeploymentContract(auth.target.target);
    return json({ profile: protocolContextToBusinessProfile(live?.businessContext) });
  } catch (error) {
    return draftErrorResponse(error, "read business context");
  }
}

export async function PATCH(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft before editing business context." }, 400);
  const parsed = edit.safeParse(await readJson(request));
  if (!parsed.success)
    return json({ error: "Enter valid business context.", issues: parsed.error.issues }, 400);
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId);
    if (draft.archived) return json({ error: "This draft is archived." }, 409);
    await saveBusinessProfile(
      auth.target.project.id,
      parsed.data.profile,
      auth.userId,
      auth.draftId,
      parsed.data.revision,
    );
    return json({ profile: parsed.data.profile, revision: parsed.data.revision + 1 });
  } catch (error) {
    return draftErrorResponse(error, "save business context");
  }
}
