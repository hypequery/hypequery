import type { MeasureCheck } from "@hypequery/onboard-engine/measure-checks";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { plainHeldReason } from "@/lib/semantic-draft/checks/held-reasons";
import { HeldReason } from "./held-reason";

const CHECK_LABELS = {
  M1: "Current rows",
  M2: "Independent total",
  J1: "Join impact",
  S1: "Rows per tenant",
} as const;

/** Proof goes straight from ClickHouse to the signed-in reviewer, never through the assistant. */
export function MeasureCheckResults({ checks }: { checks: readonly MeasureCheck[] }) {
  if (!checks.length) return null;
  return (
    <details className="space-y-2 rounded-lg border border-border p-3 text-base">
      <summary className="cursor-pointer font-medium">
        Measure verification and measured impact
      </summary>
      <ul className="space-y-3">
        {checks.map((check) => (
          <li
            key={`${check.dataset}.${check.measure}:${CHECK_LABELS[check.check]}:${check.relationship ?? ""}`}
            className="space-y-1"
          >
            <p className="font-medium">
              {check.dataset}.{check.measure} · {CHECK_LABELS[check.check]}
              {check.relationship ? ` (${check.relationship})` : ""} ·{" "}
              {!check.applicable
                ? "Not applicable"
                : check.outcome === "passed"
                  ? "Verified check"
                  : check.outcome === "failed"
                    ? "Needs review"
                    : "Not verified"}
            </p>
            <p>
              {/* What a check found stays as measured; one that didn't run says why in brief. */}
              {check.outcome === "skipped" ? (
                <HeldReason text={plainHeldReason(`${check.check}: ${check.reason}`)} />
              ) : (
                check.reason
              )}
            </p>
            {check.difference !== undefined ? (
              <p>
                Measure difference: {check.difference}
                {check.impactPercent === null
                  ? " (zero baseline; percentage undefined)"
                  : check.impactPercent !== undefined
                    ? ` (${check.impactPercent}%)`
                    : ""}
                . Row difference: {check.rowDifference ?? "unknown"}
                {check.rowImpactPercent === null
                  ? " (zero baseline)"
                  : check.rowImpactPercent !== undefined
                    ? ` (${check.rowImpactPercent}%)`
                    : ""}
                .
              </p>
            ) : null}
            {check.proof ? (
              <details>
                <summary className="cursor-pointer">Show query and result proof</summary>
                <p>
                  Checked at {check.proof.at}. Checked over all matching rows. Queries exceeding
                  limits remain unverified.
                </p>
                <div className="mt-2 space-y-2">
                  <CopyableCodeBlock label="Query" code={check.proof.sql} language="sql" />
                  <CopyableCodeBlock
                    label="Result"
                    code={JSON.stringify(check.proof.result, null, 2)}
                    language="json"
                  />
                </div>
              </details>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}
