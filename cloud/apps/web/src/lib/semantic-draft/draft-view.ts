import { reusableMeasureChecks } from "@hypequery/onboard-engine/measure-checks";
import { assistantUnavailable } from "@/lib/entitlements/assistant-key";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { readDraftLedger } from "@/lib/semantic-draft/evidence/ledger-store";
import { onboardingIssues } from "@/lib/semantic-draft/issues/issues";
import { numberFindings } from "@/lib/semantic-draft/evidence/number-findings";
import { can } from "@/lib/organizations/capabilities";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { staticGates } from "@/lib/semantic-draft/checks/gates";
import { publicationEligibility } from "@/lib/semantic-draft/eligibility/publication-eligibility";
import { draftIdentityOf } from "@/lib/semantic-draft/publish/publish";
import { draftErrorResponse } from "@/lib/semantic-draft/request";
import {
  businessContextIdentity,
  protocolContextToBusinessProfile,
} from "@/lib/semantic-draft/draft/business-context";
import { resetPhrase } from "@/lib/semantic-draft/draft/reset";
import {
  loadOrCreateDraft,
  readManagedBy,
  readSavedBaseline,
  type SemanticDraft,
} from "@/lib/semantic-draft/draft/store";
import type { DraftState } from "@/lib/semantic-draft/draft-state";

/**
 * Reads the build path a project chose before decision 0020 (onboarding's
 * `readOnboardingPreference`); passed in because onboarding sits above drafts.
 */
export type OnboardingPreferenceReader = (
  projectId: string,
) => Promise<{ readonly deployment: NonNullable<DraftState["onboardingDeployment"]> } | null>;

/**
 * Reads the datasets members confirmed as shared on purpose (`readSharedDatasets`);
 * passed in because customer access sits above drafts.
 */
export type SharedDatasetsReader = (
  projectId: string,
) => Promise<DraftState["sharedDatasets"] | null>;

/** A draft as the editor shows it: what `GET /api/semantic-draft` answers. */
export async function draftView(
  target: ProvisionedDeploymentTarget,
  draft: SemanticDraft,
  organizationSlug: string,
  role: string,
  readOnboardingPreference: OnboardingPreferenceReader,
  readSharedDatasets: SharedDatasetsReader,
) {
  const [active, baseline, shared] = await Promise.all([
    readActiveDeploymentContract(target.target),
    readSavedBaseline(target, draft.deploymentDraftId),
    readSharedDatasets(target.project.id),
  ]);
  const draftIdentity = draftIdentityOf(draft.contract);
  const issues = onboardingIssues(draft.schema, draft.contract, draft.onboardingResolutions);
  const activeIdentity = active ? draftIdentityOf(active.deployment) : null;
  // Stored checks that still stand for this model already say which measures are held, so
  // the unverified card survives a reload without running the checks again. A failed check
  // is a failure, not a hold: leave that to a check run.
  const stored = reusableMeasureChecks(draft.schema.measureChecks, draft.contract, draft.schema);
  const heldMeasures =
    stored && !stored.some((check) => check.outcome === "failed")
      ? publicationEligibility(
          draft,
          await readDraftLedger(target.project.id, draft.deploymentDraftId),
        ).held.map(({ dataset, measure, reasons, confirmable }) => ({
          dataset,
          measure,
          reasons,
          confirmable,
        }))
      : undefined;
  return {
    deploymentDraftId: draft.deploymentDraftId,
    name: draft.name,
    createdByUserId: draft.createdByUserId,
    revision: draft.revision,
    draft: draft.contract,
    /** What is live now, for "Show changes" against Production. */
    liveContract: active?.deployment ?? null,
    /** By identity, as the review compares them: publishing would write other documents. */
    documentsChanged:
      businessContextIdentity(draft.businessProfile) !==
      businessContextIdentity(protocolContextToBusinessProfile(active?.businessContext)),
    schema: draft.schema,
    businessProfile: draft.businessProfile,
    setupAnswers: draft.setupAnswers ?? null,
    onboardingIssues: issues,
    /** Findings that change a number, for the end-of-setup "Worth knowing" card. */
    numberFindings: numberFindings(draft.schema, draft.contract, draft.businessProfile, issues),
    managedBy: await readManagedBy(target.project.id),
    onboardingDeployment: (await readOnboardingPreference(target.project.id))?.deployment,
    assistantUnavailable: assistantUnavailable(),
    // Not who confirmed it or when: the editor only needs to know it is settled.
    sharedDatasets: Object.fromEntries(
      Object.entries(shared ?? {}).map(([dataset, { column }]) => [dataset, { column }]),
    ),
    archived: draft.archived,
    canReset: can(role, "organization:manage"),
    // As confirmsAsAdmin decides it on the server: the organisation's Owners and Admins.
    canVerifyMeasures: role === "owner" || role === "admin",
    gates: staticGates(draft.contract, draft.schema, draft.onboardingResolutions),
    heldMeasures,
    dirty: draftIdentity === null || draftIdentity !== activeIdentity,
    draftIdentity,
    /** Unsaved changes are the semantic diff from this to `draft`. */
    savedContract: baseline.contract,
    everSaved: baseline.saved,
    resetPhrase: resetPhrase(organizationSlug),
  };
}

/**
 * An app draft for the chat page to open with, read the way the editor's own
 * load reads it (never claiming the project), so the page needs no second
 * load. Null when it can't be read: the editor then loads it and says why.
 */
export async function loadDraftState(
  target: ProvisionedDeploymentTarget,
  member: { readonly userId: string; readonly organizationSlug: string; readonly role: string },
  draftId: string,
  readOnboardingPreference: OnboardingPreferenceReader,
  readSharedDatasets: SharedDatasetsReader,
): Promise<DraftState | null> {
  try {
    const draft = await loadOrCreateDraft(target, member.userId, draftId, { claim: false });
    const view = await draftView(
      target,
      draft,
      member.organizationSlug,
      member.role,
      readOnboardingPreference,
      readSharedDatasets,
    );
    // Exactly the JSON the API answers with, not the store's objects.
    return JSON.parse(JSON.stringify(view)) as DraftState;
  } catch {
    return null;
  }
}

/**
 * The member's working draft before the first publish, created when they have
 * none, as the editor's first load would: the chat opens on its address.
 */
export async function openWorkingDraft(
  target: ProvisionedDeploymentTarget,
  userId: string,
): Promise<{ readonly id: string } | { readonly error: string; readonly connection: boolean }> {
  try {
    return {
      id: (await loadOrCreateDraft(target, userId, undefined, { claim: false })).deploymentDraftId,
    };
  } catch (error) {
    const response = draftErrorResponse(error, "load the data model");
    const body = (await response.json()) as { error?: string };
    return {
      error: body.error ?? "Could not load the draft.",
      // 502: the ClickHouse connection failed, not the draft.
      connection: response.status === 502,
    };
  }
}
