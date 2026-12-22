import { publicationEligibility } from "@/lib/semantic-draft/eligibility/publication-eligibility";
import { readDraftLedger } from "@/lib/semantic-draft/evidence/ledger-store";
import { draftIdentityOf, publishGates } from "@/lib/semantic-draft/publish/publish";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { loadOrCreateDraft, saveMeasureChecks } from "@/lib/semantic-draft/draft/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Gate 4 runs up to 50 bounded ClickHouse probes.
export const maxDuration = 120;

/**
 * Dry run: all five gates on the current draft. Measure checks stored for this
 * exact model and schema are reused unless `?fresh=1`.
 */
export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false);
  if (auth.response) return auth.response;
  try {
    const draft = await loadOrCreateDraft(auth.target, auth.userId, auth.draftId, {
      claim: false,
    });
    // An archived draft can't be published: refuse before running ClickHouse gates.
    if (draft.archived) return json({ error: "This draft is archived." }, 409);
    const { gates } = await publishGates(
      auth.target,
      draft.contract,
      draft.schema,
      auth.userId,
      draft.onboardingResolutions,
      // "Check again" reruns every measure check; otherwise stored ones for this model stand.
      {
        fresh: new URL(request.url).searchParams.get("fresh") === "1",
        businessProfile: draft.businessProfile,
      },
    );
    const checks = gates.find((gate) => gate.gate === "execution")?.measureChecks;
    if (checks) await saveMeasureChecks(draft, checks);
    const eligibility = publicationEligibility(
      {
        ...draft,
        schema: {
          ...draft.schema,
          measureChecks:
            gates.find((gate) => gate.gate === "execution")?.measureChecks ??
            draft.schema.measureChecks,
        },
      },
      await readDraftLedger(auth.target.project.id, draft.deploymentDraftId),
    );
    return json({
      heldMeasures: eligibility.held,
      gates,
      draftIdentity: draftIdentityOf(draft.contract),
      expectedRevision: auth.target.project.currentRevision,
      // After the first publish, unverified measures no longer hold a draft back
      // (publication-plan.ts): the model's own checks decide.
      canPublish:
        gates.every((gate) => gate.ok) &&
        (Boolean(auth.target.project.currentRevision) ||
          (Boolean(eligibility.contract) &&
            draftIdentityOf(eligibility.contract) === draftIdentityOf(draft.contract))),
    });
  } catch (error) {
    return draftErrorResponse(error, "check the data model");
  }
}
