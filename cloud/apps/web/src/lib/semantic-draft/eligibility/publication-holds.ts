import { measureCheckFingerprint } from "@hypequery/onboard-engine/measure-checks";
import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import { publicationEligibility } from "./publication-eligibility";
import type { SemanticDraft } from "../draft/draft-record";

const MAX_REASONS = 3;

/**
 * Which measures won't publish yet and why, from the same eligibility check
 * staging and publishing use, so the assistant reports real holds instead of
 * guessing. Before current checks exist, it says so rather than listing every
 * measure as held.
 *
 * Once the project has published, these measures are only unverified: they
 * publish with the rest (decision 0014, amended 2026-11-18). `blocksPublishing`
 * tells the assistant which it is, so it never says a published project's
 * draft is waiting on them. Failed checks are gate failures, reported apart.
 */
export function publicationHolds(
  draft: SemanticDraft,
  ledger: readonly OnboardingEntry[],
  /** Whether the project has a published version; unknown counts as not yet. */
  published = false,
) {
  const checks = draft.schema.measureChecks ?? [];
  const fingerprint = measureCheckFingerprint(draft.contract, draft.schema);
  if (!checks.some((check) => check.fingerprint === fingerprint))
    return {
      checked: false,
      note: "Staging hasn't checked this version of the draft yet; holds are known after it does.",
    };
  const { held } = publicationEligibility(draft, ledger);
  return {
    checked: true,
    blocksPublishing: !published,
    ...(published
      ? {
          note: "These measures are unverified, not blocked: they publish with the rest of the draft. The draft chat lists them under Review unverified measures.",
        }
      : {}),
    held: held.map(({ dataset, measure, reasons, confirmable }) => ({
      dataset,
      measure,
      reasons: reasons.slice(0, MAX_REASONS),
      // A member can accept it as unverified in one step.
      confirmable,
    })),
  };
}
