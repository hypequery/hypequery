import { publicationPlan } from "./publish/publication-plan";
import { readPublishedDeploymentContract } from "@/lib/control-plane/active-contract";
import { readDraftLedger } from "@/lib/semantic-draft/evidence/ledger-store";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import {
  draftStagingUrl,
  storeDraftRelease,
  withDraftSubmission,
  type DraftSubmission,
} from "@/lib/control-plane/drafts";
import type { GateResult } from "./checks/gate-types";
import { draftIdentityOf, publishGates } from "./publish/publish";
import { json } from "./request";
import { loadOrCreateDraft, saveMeasureChecks } from "./draft/store";

/** The 409 body code for an archived draft, so callers never compare the message. */
export const DRAFT_ARCHIVED_CODE = "DRAFT_ARCHIVED";

export type SavedDraft = {
  readonly draftId: string;
  readonly name: string;
  readonly revision: number;
  readonly releaseIdentity: string;
  readonly stagingUrl: string;
};

/** How a save ended; each surface words it its own way (`saveOutcomeResponse`, drafts.save). */
export type SaveOutcome =
  | { readonly status: "saved"; readonly body: SavedDraft }
  | { readonly status: "stale" | "archived" | "empty"; readonly message: string }
  | { readonly status: "gates-failed"; readonly gates: readonly GateResult[] }
  | {
      readonly status: "held";
      readonly message: string;
      readonly held: ReturnType<typeof publicationPlan>["eligibility"]["held"];
      readonly gates: readonly GateResult[];
    };

/** The dashboard routes' answer for a save. */
export function saveOutcomeResponse(outcome: SaveOutcome): Response {
  switch (outcome.status) {
    case "saved":
      return json(outcome.body);
    case "stale":
      return json({ error: outcome.message }, 409);
    case "archived":
      return json({ error: outcome.message, code: DRAFT_ARCHIVED_CODE }, 409);
    case "empty":
      return json({ error: outcome.message }, 422);
    case "gates-failed":
      return json({ gates: outcome.gates }, 422);
    case "held":
      return json({ error: outcome.message, held: outcome.held, gates: outcome.gates }, 422);
  }
}

/** Used by both the chat Save button and the draft resource API. Never activates. */
export async function saveWorkingDraft(input: {
  target: ProvisionedDeploymentTarget;
  draftId: string;
  userId: string;
  organizationId: string;
  role: string;
  expectedDraftIdentity: string;
  expectedRevision?: number;
}): Promise<SaveOutcome> {
  const draft = await loadOrCreateDraft(input.target, input.userId, input.draftId);
  if (
    (input.expectedRevision !== undefined && draft.revision !== input.expectedRevision) ||
    draftIdentityOf(draft.contract) !== input.expectedDraftIdentity
  ) {
    return { status: "stale", message: "The data model changed. Review it and save again." };
  }
  if (draft.archived) return { status: "archived", message: "This draft is archived." };
  if (draft.contract.datasets.length === 0)
    return { status: "empty", message: "Add at least one dataset before saving." };
  const { gates, bundle } = await publishGates(
    input.target,
    draft.contract,
    draft.schema,
    input.userId,
    draft.onboardingResolutions,
    { businessProfile: draft.businessProfile },
  );
  const measureChecks = gates.find((gate) => gate.gate === "execution")?.measureChecks;
  if (measureChecks) await saveMeasureChecks(draft, measureChecks);
  if (!bundle || !gates.every((gate) => gate.ok)) return { status: "gates-failed", gates };
  const checkedDraft = {
    ...draft,
    schema: {
      ...draft.schema,
      measureChecks:
        gates.find((gate) => gate.gate === "execution")?.measureChecks ??
        draft.schema.measureChecks,
    },
  };
  // Same answer as the review page and promote (publication-plan.ts), against Production.
  const production = input.target.project.currentRevision
    ? await readPublishedDeploymentContract(
        input.target.target,
        input.target.project.currentRevision,
      )
    : undefined;
  const { eligibility } = publicationPlan(
    checkedDraft,
    await readDraftLedger(input.target.project.id, input.draftId),
    production?.deployment,
  );
  if (
    !eligibility.contract ||
    draftIdentityOf(eligibility.contract) !== draftIdentityOf(draft.contract)
  )
    return {
      status: "held",
      message:
        "Some measures are held pending independent verification. Publish sends the others live; held ones stay in this draft.",
      held: eligibility.held,
      gates,
    };
  const submission: DraftSubmission = { name: draft.name };
  await withDraftSubmission(submission, () =>
    storeDraftRelease({
      ...bundle,
      draftName: draft.name,
      draftId: input.draftId,
      workingRevision: draft.revision,
      access: {
        projectId: input.target.project.id,
        organizationId: input.organizationId,
        role: input.role,
      },
      principal: { kind: "session", userId: input.userId },
      source: "chat",
    }),
  );
  const saved = submission.result!;
  return {
    status: "saved",
    body: {
      draftId: saved.draftId,
      name: saved.name,
      revision: draft.revision,
      releaseIdentity: bundle.releaseIdentity,
      stagingUrl: draftStagingUrl(saved.project, saved.draftId),
    },
  };
}
