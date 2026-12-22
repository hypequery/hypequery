import { readDraftLedger } from "@/lib/semantic-draft/evidence/ledger-store";
import { draftConfidence } from "@/lib/semantic-draft/publish/measure-confidence-draft";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { readDraft } from "@/lib/semantic-draft/draft/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Each draft measure's confidence level and reasons, for setup's review queue (C2). */
export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft before reviewing measures." }, 400);
  try {
    const projectId = auth.target.project.id;
    const draft = await readDraft(projectId, auth.draftId);
    if (!draft) return json({ error: "Draft not found for this project." }, 404);
    return json({
      revision: draft.revision,
      measures: draftConfidence(draft, await readDraftLedger(projectId, auth.draftId)),
    });
  } catch (error) {
    return draftErrorResponse(error, "review measure confidence");
  }
}
