import { readJson } from "@/lib/http/bounded-body";
import { SHA256_HEX } from "@/lib/id-patterns";
import { publicationEligibility } from "@/lib/semantic-draft/eligibility/publication-eligibility";
import { readDraftLedger } from "@/lib/semantic-draft/evidence/ledger-store";
import { z } from "zod";
import { exportCloudPublication } from "@/lib/deployments/export";
import { readOnboardingPreference } from "@/lib/onboarding/preference-store";
import {
  authorizeSemanticDraftRequest,
  draftErrorResponse,
  json,
} from "@/lib/semantic-draft/request";
import { readDraft, readManagedBy } from "@/lib/semantic-draft/draft/store";
import { draftIdentityOf, publishGates } from "@/lib/semantic-draft/publish/publish";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const bodySchema = z
  .object({
    expectedRevision: z.number().int().positive(),
    expectedIdentity: z.string().regex(SHA256_HEX),
  })
  .strict();

/** Validate the exact working model for export without saving/activating an app release. */
export async function POST(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true);
  if (auth.response) return auth.response;
  if (!auth.draftId) return json({ error: "Select the model to export." }, 400);
  const body = bodySchema.safeParse(await readJson(request));
  if (!body.success) return json({ error: "Reload the model before exporting." }, 400);
  try {
    const [preference, managedBy, draft] = await Promise.all([
      readOnboardingPreference(auth.target.project.id),
      readManagedBy(auth.target.project.id),
      readDraft(auth.target.project.id, auth.draftId),
    ]);
    if (
      managedBy !== null ||
      preference?.deployment !== "code" ||
      preference.startingPoint !== "assisted" ||
      auth.target.project.currentRevision
    )
      return json({ error: "Export is available for an unpublished assisted code setup." }, 409);
    if (!draft || draft.archived) return json({ error: "The model is unavailable." }, 404);
    if (
      draft.revision !== body.data.expectedRevision ||
      draftIdentityOf(draft.contract) !== body.data.expectedIdentity
    )
      return json({ error: "The model changed. Review it before exporting again." }, 409);
    const { gates } = await publishGates(
      auth.target,
      draft.contract,
      draft.schema,
      auth.userId,
      draft.onboardingResolutions,
      { businessProfile: draft.businessProfile },
    );
    if (!gates.every((gate) => gate.ok))
      return json({ error: "Fix the model's validation errors before exporting.", gates }, 422);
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
      await readDraftLedger(auth.target.project.id, auth.draftId),
    );
    if (
      !eligibility.contract ||
      eligibility.held.length ||
      draftIdentityOf(eligibility.contract) !== draftIdentityOf(draft.contract)
    )
      return json(
        {
          error: "Resolve held measures and onboarding decisions before exporting the whole model.",
          heldMeasures: eligibility.held,
        },
        422,
      );
    const current = await readDraft(auth.target.project.id, auth.draftId);
    if (!current || current.archived || current.revision !== draft.revision)
      return json(
        { error: "The model changed while checks were running. Review and export again." },
        409,
      );
    const publication = exportCloudPublication(draft.contract, draft.businessProfile);
    return json({ ...publication, revision: draft.revision, target: auth.target.target });
  } catch (error) {
    return draftErrorResponse(error, "export the model");
  }
}
