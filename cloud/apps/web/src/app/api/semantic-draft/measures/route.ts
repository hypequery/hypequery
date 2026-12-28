import { readJson } from "@/lib/http/bounded-body";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { loadOrCreateDraft, saveDraftContract } from "@/lib/semantic-draft/draft/store";
import { applyTool } from "@/lib/semantic-draft/tools/tools";
import { saveAsMeasureInput, saveAsMeasureSchema } from "@/lib/semantic-draft/save-as-measure";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * "Save as a measure" from a dashboard tile: a filtered measure or a
 * formula becomes a measure in the draft the request names, through the same
 * checks as the assistant's `upsert_measure`. Nothing is live until the draft
 * is published.
 */
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Choose a draft to save the measure to." }, 400);
  const parsed = saveAsMeasureSchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "This can't be saved as a measure." }, 400);
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId);
    const input = saveAsMeasureInput(draft.contract, parsed.data);
    if (typeof input === "string") return json({ error: input }, 422);
    const outcome = applyTool("upsert_measure", input, draft.contract, draft.schema);
    if (outcome.isError) {
      const { error } = JSON.parse(outcome.content) as { error: unknown };
      const reasons = Array.isArray(error) ? error.map(String) : [String(error)];
      return json({ error: `The draft refused the measure: ${reasons.join("; ")}` }, 422);
    }
    await saveDraftContract(
      auth.target.project.id,
      outcome.contract,
      auth.userId,
      auth.draftId,
      draft.revision,
    );
    return json({ draftId: auth.draftId, dataset: input.dataset, measure: input.name }, 201);
  } catch (error) {
    return draftErrorResponse(error, "save the measure");
  }
}
