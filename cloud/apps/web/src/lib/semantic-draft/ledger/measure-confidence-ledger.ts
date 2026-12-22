import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";
import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import {
  scoreMeasure,
  withInputs,
  type CheckSignal,
  type MeasureConfidence,
} from "../checks/measure-confidence";

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];

/** Ledger entries about one measure: its own, or its table's when they name no measure. */
export function relevantEntries(
  entries: readonly OnboardingEntry[],
  dataset: Dataset,
  measure: string,
) {
  const name = `${dataset.name}.${measure}`;
  // A SQL-sourced dataset reads no table, so no table entry is about it.
  const table = tableSourceOf(dataset);
  const aboutTable = (entry: OnboardingEntry) =>
    table !== undefined && entry.appliesTo.tables.includes(table);
  return entries.filter(
    (entry) =>
      entry.status !== "superseded" &&
      ((entry.document && aboutTable(entry)) ||
        (entry.appliesTo.measures.length
          ? entry.appliesTo.measures.includes(name)
          : aboutTable(entry))),
  );
}

// A member's statement about a number (a confirmed total, an anchor) or a sampled
// column observation is evidence, not an assumption the definition rests on.
const NOT_ASSUMED = /^(?:number-check|anchor|semantics):/;

/** Recorded assumptions a measure's definition rests on, as their claims. */
export function assumptionsOf(relevant: readonly OnboardingEntry[]) {
  return relevant
    .filter(
      (entry) =>
        entry.kind === "assumption" &&
        entry.status === "active" &&
        !NOT_ASSUMED.test(entry.logicalKey),
    )
    .map((entry) => entry.claim);
}

/** Why a check failed, in the member's words. */
export function failedCheckReason(check: string, relationship?: string) {
  if (check === "J1")
    return `Joining ${relationship ?? "another dataset"} changes its total, so rows are counted more than once.`;
  return (
    {
      M1: "Raw rows and current records give different totals.",
      M2: "A second, independent calculation gives a different total.",
      S1: "Some rows it counts belong to no customer.",
    }[check] ?? `The ${check} check failed.`
  );
}

const MEASURE_CHECKS = new Set(["M1", "M2", "J1", "S1"]);

/** Check signals from the measure-check facts a release's ledger froze. */
export function ledgerChecks(relevant: readonly OnboardingEntry[]): CheckSignal[] {
  const cells = relevant.filter(
    (entry) =>
      entry.kind === "fact" &&
      entry.logicalKey.startsWith("measure:") &&
      entry.check &&
      MEASURE_CHECKS.has(entry.check.id) &&
      entry.check.applicable !== false,
  );
  if (!cells.length) return [{ kind: "unchecked", reason: "Not checked automatically." }];
  return cells.flatMap((entry): CheckSignal[] => {
    const check = entry.check!;
    if (check.outcome === "failed")
      return [{ kind: "failed", reason: failedCheckReason(check.id, check.relationship) }];
    if (entry.status === "stale")
      return [{ kind: "unchecked", reason: "Checked against an earlier version of the model." }];
    // A published measure with a skipped check went live on a member's confirmation.
    if (check.outcome === "skipped")
      return [
        {
          kind: "unchecked",
          reason: "Not checked automatically; published on your team's confirmation.",
        },
      ];
    return entry.confidence === "high"
      ? []
      : [
          {
            kind: "partial",
            reason: "Checked on part of the data only (a sample, or one customer's rows).",
          },
        ];
  });
}

/** Each live measure's level, from the ledger frozen with its release. */
export function ledgerMeasureConfidence(
  entries: readonly OnboardingEntry[],
  contract: ProtocolDeploymentContractAnyVersion | null,
): MeasureConfidence[] {
  if (!contract) return [];
  const scores = contract.datasets.flatMap((dataset) =>
    dataset.measures.map((measure) => {
      const relevant = relevantEntries(entries, dataset, measure.name);
      return {
        dataset: dataset.name,
        measure: measure.name,
        ...scoreMeasure({
          dataset,
          measure,
          checks: ledgerChecks(relevant),
          assumptions: assumptionsOf(relevant),
        }),
      };
    }),
  );
  return withInputs(contract, scores);
}
