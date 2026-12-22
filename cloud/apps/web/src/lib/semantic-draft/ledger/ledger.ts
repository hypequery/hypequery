import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { CONFIDENCE_LABEL } from "@/lib/semantic-draft/checks/measure-confidence";
import {
  ledgerMeasureConfidence,
  relevantEntries,
} from "@/lib/semantic-draft/ledger/measure-confidence-ledger";
import type { OnboardingEntry } from "./entry";

export type { DocumentDecision, OnboardingEntry } from "./entry";

/** Never send proof rows, SQL or fingerprints to an AI provider. */
export function ledgerContext(
  entries: readonly OnboardingEntry[],
  contract: ProtocolDeploymentContractAnyVersion | null,
) {
  // C2's level per measure: checks, modelling risks and copy. Below High, answers caveat it.
  const levels = ledgerMeasureConfidence(entries, contract);
  return (contract?.datasets ?? []).flatMap((dataset) =>
    dataset.measures.map((measure) => {
      const name = `${dataset.name}.${measure.name}`;
      const review = levels.find(
        (item) => item.dataset === dataset.name && item.measure === measure.name,
      );
      const belowHigh = review && review.level !== "high";
      const relevant = relevantEntries(entries, dataset, measure.name);
      // A metadata finding or a business decision cannot stand in for independent verification.
      const checks = [
        "M1",
        "M2",
        ...dataset.relationships
          .filter((relationship) => relationship.queryable)
          .map((relationship) => `J1:${relationship.name}`),
        ...(dataset.tenant.kind !== "not-required" || dataset.endpoint?.tenant.kind === "required"
          ? ["S1"]
          : []),
        ...relevant.flatMap((entry) => entry.requiredChecks ?? []),
      ];
      // An Owner or Admin vouched for this measure (decision 0014, 2026-11-20).
      const vouched = relevant.some(
        (entry) => entry.status === "active" && entry.adminConfirmation !== undefined,
      );
      const verified =
        vouched ||
        checks.every((id) => {
          const cells = relevant.filter(
            (entry) =>
              entry.check?.applicable !== false &&
              (id.startsWith("J1:")
                ? entry.check?.id === "J1" && entry.check.relationship === id.slice(3)
                : entry.check?.id === id),
          );
          return (
            cells.length > 0 &&
            cells.every(
              (entry) =>
                entry.status === "active" &&
                entry.kind === "fact" &&
                entry.confidence === "high" &&
                entry.check?.outcome === "passed" &&
                entry.proof,
            )
          );
        });
      const low = relevant.some(
        (entry) =>
          entry.status === "stale" ||
          entry.confidence === "low" ||
          entry.check?.outcome === "failed",
      );
      const doubtful =
        low ||
        review?.level === "needs-review" ||
        relevant.some((entry) => entry.confidenceCeiling === "low");
      // Vouched for and nothing failed or went stale: verified, with nothing to caveat.
      const vouchedHigh = vouched && !doubtful;
      return {
        measure: name,
        confidence: doubtful
          ? "low"
          : vouchedHigh ||
              (verified &&
                !belowHigh &&
                !relevant.some((entry) => entry.confidenceCeiling === "medium"))
            ? "high"
            : "medium",
        caveats: vouchedHigh
          ? []
          : [
              ...(belowHigh
                ? [`${CONFIDENCE_LABEL[review.level]}: ${review.reasons.join(" ")}`]
                : []),
              ...(!verified
                ? [
                    "Independent measure verification is incomplete; treat this answer as provisional.",
                  ]
                : []),
              ...relevant
                .filter(
                  (entry) =>
                    entry.kind !== "fact" ||
                    entry.confidence !== "high" ||
                    entry.status === "stale",
                )
                .map((entry) => ({
                  kind: entry.kind,
                  claim: entry.claim,
                  evidence: entry.evidence,
                  confidence: entry.confidence,
                  impact: entry.impact,
                  status: entry.status,
                })),
            ],
      };
    }),
  );
}
