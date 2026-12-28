import {
  authorizeDraftResource,
  draftResourceError,
  type DraftParams,
} from "@/lib/deployments/draft-resource";
import { MAX_MODEL_BODY_BYTES, readJson } from "@/lib/http/bounded-body";
import { json } from "@/lib/http/json";
import { gateProtocol } from "@/lib/semantic-draft/checks/gates";
import { loadOrCreateDraft, readManagedBy } from "@/lib/semantic-draft/draft/store";
import {
  measureEditRequestSchema,
  validateMeasureEdits,
} from "@/lib/semantic-draft/edits/measure-edit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Authenticated preview only; PUT on the draft resource owns persistence/CAS. */
export async function POST(request: Request, { params }: DraftParams) {
  const { draftId } = await params;
  const auth = await authorizeDraftResource(request, draftId, true);
  if (auth.response) return auth.response;
  const parsed = measureEditRequestSchema.safeParse(await readJson(request, MAX_MODEL_BODY_BYTES));
  if (!parsed.success) return json({ error: "Enter the draft revision and dataset changes." }, 400);
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, draftId);
    if (
      draft.archived ||
      auth.named.source === "code" ||
      (await readManagedBy(auth.target.project.id)) === "code"
    )
      return json({ error: "This draft cannot be edited in hypequery." }, 409);
    if (draft.revision !== parsed.data.expectedRevision)
      return json({ error: "This draft changed. Reload it before editing again." }, 409);
    if (parsed.data.against) {
      const gate = gateProtocol(parsed.data.against);
      if (!gate.ok) return json({ ok: false, issues: gate.issues, references: [] }, 422);
    }
    const result = validateMeasureEdits(
      (parsed.data.against as typeof draft.contract | undefined) ?? draft.contract,
      draft.schema,
      parsed.data.dataset,
      parsed.data.measures,
      parsed.data.access,
      parsed.data.dimensions,
      parsed.data.filters,
    );
    return json(result, result.ok ? 200 : 422);
  } catch (error) {
    return draftResourceError(error, "validate the dataset changes");
  }
}
