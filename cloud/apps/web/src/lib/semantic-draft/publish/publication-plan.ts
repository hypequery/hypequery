import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import { publicationEligibility } from "../eligibility/publication-eligibility";
import { draftIdentityOf } from "./publish";
import type { SemanticDraft } from "../draft/draft-record";

/**
 * What a draft can publish, decided in one place for the review page, save and
 * promote, so they never disagree.
 *
 * Before the first publish (onboarding), measures must be verified: when every
 * one passes, the whole draft goes live; otherwise only its ready measures can.
 *
 * Once a project has published (decision 0014, amended 2026-11-18), measure
 * verification no longer gates a draft: the whole draft publishes, and what
 * isn't verified is reported as `unverified` for the draft chat to show. The
 * model's own checks (valid contract, schema, test queries) still gate save,
 * and a failed measure check is an issue on the test-queries gate (gates.ts),
 * so failures still block; only unverified measures stop blocking.
 */
export function publicationPlan(
  draft: SemanticDraft,
  ledger: readonly OnboardingEntry[],
  production: ProtocolDeploymentContractAnyVersion | null | undefined,
) {
  const full = publicationEligibility(draft, ledger);
  if (production) {
    const ready = draft.contract.datasets.flatMap((dataset) =>
      dataset.measures.map((measure) => ({ dataset: dataset.name, measure: measure.name })),
    );
    return {
      eligibility: { contract: draft.contract, ready, held: [], blockingReasons: [] },
      held: [],
      unverified: full.held,
      whole: true,
      readyOnly: false,
      releaseIdentity: draftIdentityOf(draft.contract),
    };
  }
  const whole =
    Boolean(full.contract) && draftIdentityOf(full.contract!) === draftIdentityOf(draft.contract);
  const eligibility = whole ? full : publicationEligibility(draft, ledger, production);
  const ready = eligibility.contract;
  return {
    eligibility,
    held: eligibility.held,
    /** Not verified, but not holding anything back; empty before the first publish. */
    unverified: [] as typeof eligibility.held,
    /** Every measure passes: the whole draft can go live. */
    whole,
    /** Some measures are held, and the rest can go live on their own. */
    readyOnly: !whole && Boolean(ready) && eligibility.held.length > 0,
    /** The release that would go live: the whole draft, or its ready measures. */
    releaseIdentity: ready ? draftIdentityOf(ready) : null,
  };
}

export type PublicationPlan = ReturnType<typeof publicationPlan>;
