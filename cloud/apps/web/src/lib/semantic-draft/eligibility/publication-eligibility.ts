import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { measureCheckFingerprint } from "@hypequery/onboard-engine/measure-checks";
import { onboardingIssues } from "@/lib/semantic-draft/issues/issues";
import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import { staticGates } from "../checks/gates";
import { selectPassingMeasures } from "./partial-selection";
import type { SemanticDraft } from "../draft/draft-record";

/** Promotion never trusts a client-selected list or a stale preparation result. */
export function publicationEligibility(
  draft: SemanticDraft,
  ledger: readonly OnboardingEntry[],
  published?: ProtocolDeploymentContractAnyVersion | null,
) {
  return selectPassingMeasures({
    contract: draft.contract,
    gates: staticGates(draft.contract, draft.schema, draft.onboardingResolutions),
    checks: draft.schema.measureChecks ?? [],
    fingerprint: measureCheckFingerprint(draft.contract, draft.schema),
    ledger,
    published,
    issues: onboardingIssues(draft.schema, draft.contract, draft.onboardingResolutions),
    schema: draft.schema,
    confirmations: draft.schema.measureConfirmations,
  });
}
