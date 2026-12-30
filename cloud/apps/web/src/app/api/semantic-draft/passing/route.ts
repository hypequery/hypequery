import { DeploymentIntakeError } from "@hypequery/deployment";
import { z } from "zod";
import { readJson } from "@/lib/http/bounded-body";
import { SHA256_HEX } from "@/lib/id-patterns";
import { partialPublishGates } from "@/lib/semantic-draft/publish/partial-publish";
import { readSharedDatasets } from "@/lib/customer-access/shared-datasets-store";
import { unscopedDatasets } from "@/lib/customer-access/unscoped-datasets";
import { draftIdentityOf } from "@/lib/semantic-draft/publish/publish";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { loadOrCreateDraft, saveMeasureChecks } from "@/lib/semantic-draft/draft/store";
import {
  draftStagingUrl,
  storeDraftRelease,
  withDraftSubmission,
  type DraftSubmission,
} from "@/lib/control-plane/drafts";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;
const identity = z.string().regex(SHA256_HEX);
const bodySchema = z
  .object({
    expectedDraftIdentity: identity,
    expectedSelectionIdentity: identity,
    expectedWorkingRevision: z.number().int().positive(),
    expectedRevision: identity.nullable(),
  })
  .strict();

export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false);
  if (auth.response) return auth.response;
  if (!auth.draftId)
    return json({ error: "Select a draft before reviewing passing measures." }, 400);
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId, {
      claim: false,
    });
    if (draft.archived) return json({ error: "This draft is archived." }, 409);
    // A preview: what's ready, without verifying the subset (publishing does that once).
    const result = await partialPublishGates(auth.target, draft, auth.userId, {
      verifySubset: false,
    });
    if (result.fullChecks.length) await saveMeasureChecks(draft, result.fullChecks);
    return json({
      draftIdentity: draftIdentityOf(draft.contract),
      workingRevision: draft.revision,
      expectedRevision: auth.target.project.currentRevision,
      selectionIdentity: result.selection.contract
        ? draftIdentityOf(result.selection.contract)
        : null,
      selection: result.selection,
      // Of the subset, not the draft: some datasets stay behind or lose their endpoint.
      unscopedDatasets: result.selection.contract
        ? unscopedDatasets(
            result.selection.contract,
            await readSharedDatasets(auth.target.project.id),
            draft.schema,
          )
        : [],
      gates: result.gates,
      canPublish: Boolean(result.selection.contract),
    });
  } catch (error) {
    return draftErrorResponse(error, "review passing measures");
  }
}

/** Explicit staging of exactly the reviewed safe subset; the full working draft is untouched. */
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select a draft before saving passing measures." }, 400);
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Review the passing measures before saving." }, 400);
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId);
    if (
      draft.archived ||
      draft.revision !== parsed.data.expectedWorkingRevision ||
      draftIdentityOf(draft.contract) !== parsed.data.expectedDraftIdentity ||
      auth.target.project.currentRevision !== parsed.data.expectedRevision
    )
      return json({ error: "This draft changed. Publish again to check what's ready." }, 409);
    const result = await partialPublishGates(auth.target, draft, auth.userId);
    // A failed/newer check must replace earlier evidence even when staging is refused.
    if (result.fullChecks.length) await saveMeasureChecks(draft, result.fullChecks);
    if (!result.bundle || !result.selection.contract)
      return json(
        {
          error: "No reviewed passing subset can be published.",
          selection: result.selection,
          gates: result.gates,
        },
        422,
      );
    if (draftIdentityOf(result.selection.contract) !== parsed.data.expectedSelectionIdentity)
      return json({ error: "Verification changed the passing subset. Review it again." }, 409);
    const submission: DraftSubmission = { name: draft.name };
    await withDraftSubmission(submission, () =>
      storeDraftRelease({
        ...result.bundle!,
        draftName: draft.name,
        draftId: auth.draftId!,
        workingRevision: draft.revision,
        access: {
          projectId: auth.target.project.id,
          organizationId: auth.context.organization.id,
          role: auth.context.membership.role,
        },
        principal: { kind: "session", userId: auth.userId },
        source: "chat",
      }),
    );
    const saved = submission.result!;
    return json({
      releaseIdentity: result.bundle.releaseIdentity,
      expectedRevision: auth.target.project.currentRevision,
      expectedWorkingRevision: draft.revision,
      stagingUrl: draftStagingUrl(saved.project, saved.draftId),
      selection: result.selection,
    });
  } catch (error) {
    if (error instanceof DeploymentIntakeError && error.code === "HQ_INTAKE_CONFLICT")
      return json({ error: error.message }, 409);
    return draftErrorResponse(error, "save passing measures");
  }
}
