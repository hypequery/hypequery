import { readPublishedDeploymentContract } from "@/lib/control-plane/active-contract";
import { measureCheckFingerprint } from "@hypequery/onboard-engine/measure-checks";
import { onboardingIssues } from "@/lib/semantic-draft/issues/issues";
import { readDraftLedger } from "@/lib/semantic-draft/evidence/ledger-store";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import type { SemanticDraft } from "../draft/draft-record";
import { draftIdentityOf, publishGates } from "./publish";
import { selectPassingMeasures } from "../eligibility/partial-selection";

/** Check the full working snapshot once, then independently validate the exact release subset. */
export async function partialPublishGates(
  target: ProvisionedDeploymentTarget,
  draft: SemanticDraft,
  userId: string,
  /**
   * A preview only says what's ready, from the full draft's checks (reused when
   * stored for this model). Publishing verifies the exact subset, once.
   */
  { verifySubset = true }: { verifySubset?: boolean } = {},
) {
  const [full, ledger, published] = await Promise.all([
    publishGates(target, draft.contract, draft.schema, userId, draft.onboardingResolutions, {
      businessProfile: draft.businessProfile,
    }),
    readDraftLedger(target.project.id, draft.deploymentDraftId),
    target.project.currentRevision
      ? readPublishedDeploymentContract(target.target, target.project.currentRevision)
      : null,
  ]);
  const fullChecks = full.gates.find((gate) => gate.gate === "execution")?.measureChecks ?? [];
  const selection = selectPassingMeasures({
    contract: draft.contract,
    // Discovery is checked on the projected exposure, which intentionally excludes supporting endpoints.
    gates: full.gates.filter((gate) => gate.gate !== "discovery"),
    checks: fullChecks,
    fingerprint: measureCheckFingerprint(draft.contract, draft.schema),
    ledger,
    issues: onboardingIssues(draft.schema, draft.contract, draft.onboardingResolutions),
    published: published?.deployment,
    schema: draft.schema,
    confirmations: draft.schema.measureConfirmations,
  });
  if (!selection.contract) return { gates: full.gates, bundle: null, selection, fullChecks };
  if (!verifySubset) return { gates: full.gates, bundle: null, selection, fullChecks };
  const selected =
    draftIdentityOf(selection.contract) === draftIdentityOf(draft.contract)
      ? full
      : await publishGates(
          target,
          selection.contract,
          draft.schema,
          userId,
          draft.onboardingResolutions,
          // The subset is a release too: it carries the draft's whole profile.
          { businessProfile: draft.businessProfile },
        );
  const checkedSelection = selectPassingMeasures({
    contract: selection.contract,
    gates: selected.gates,
    checks: selected.gates.find((gate) => gate.gate === "execution")?.measureChecks ?? [],
    fingerprint: measureCheckFingerprint(selection.contract, draft.schema),
    ledger,
    // Confirmations are scoped per measure, so they hold for the projected subset too.
    schema: draft.schema,
    confirmations: draft.schema.measureConfirmations,
  });
  if (
    !selected.gates.every((gate) => gate.ok) ||
    !checkedSelection.contract ||
    draftIdentityOf(checkedSelection.contract) !== draftIdentityOf(selection.contract)
  ) {
    const invalid = new Set(
      (checkedSelection.held.length ? checkedSelection.held : selection.ready).map(
        (measure) => `${measure.dataset}.${measure.measure}`,
      ),
    );
    // A newer failed/unknown result invalidates earlier passes, without asserting subset proof as full proof.
    const downgraded = fullChecks.map((check) =>
      invalid.has(`${check.dataset}.${check.measure}`)
        ? {
            ...check,
            outcome: "skipped" as const,
            proof: null,
            reason:
              "A later subset verification was incomplete or failed. Publish again to check what's ready.",
          }
        : check,
    );
    return {
      gates: selected.gates,
      bundle: null,
      fullChecks: downgraded,
      selection: {
        ...selection,
        contract: null,
        ready: selection.ready.filter(
          (measure) => !invalid.has(`${measure.dataset}.${measure.measure}`),
        ),
        held: [...selection.held, ...checkedSelection.held],
        blockingReasons: [
          ...selection.blockingReasons,
          "The exact subset could not pass its latest checks. Publish again to check what's ready.",
        ],
      },
    };
  }
  return { ...selected, selection, fullChecks };
}
