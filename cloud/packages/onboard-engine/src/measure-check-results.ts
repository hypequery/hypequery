import { compareValues, decimal, difference } from "./measure-check-compare";
import type { Job } from "./measure-check-plan";
import { MEASURE_CHECK_LIMITS, type MeasureCheck } from "./measure-check-types";

/** What a sample scope says about the rows each route read. */
function scopeOf(row: Record<string, unknown>): MeasureCheck["scope"] {
  return String(row.complete) === "0"
    ? { kind: "sample", rows: MEASURE_CHECK_LIMITS.sampleRows }
    : undefined;
}

/** S1: no counted row is outside every tenant. */
function readTenantCoverage(job: Job, row: Record<string, unknown>, proof: MeasureCheck["proof"]) {
  const outside = decimal(row.outside).value;
  const scope = scopeOf(row);
  const empty = decimal(row.rows).value === 0n;
  return {
    ...job.result,
    outcome: empty ? "skipped" : outside === 0n ? "passed" : "failed",
    ...(empty ? { coverage: "no-verifier" as const } : {}),
    reason: empty
      ? "The source has no rows this measure counts; there is nothing to check per tenant."
      : outside === 0n
        ? `Every row this measure counts belongs to a tenant${scope ? `, in a sample of about ${scope.rows.toLocaleString("en-US")} rows` : ""}.`
        : `${outside.toLocaleString("en-US")} ${outside === 1n ? "row this measure counts has" : "rows this measure counts have"} no tenant value, so no tenant's numbers include them.`,
    ...(scope ? { scope } : {}),
    proof,
  } satisfies MeasureCheck;
}

/** Reads one completed cell's single result row into its outcome and reason. */
export function readCheckResult(
  job: Job,
  row: Record<string, unknown>,
  proof: NonNullable<MeasureCheck["proof"]>,
): MeasureCheck {
  if (job.result.check === "S1") return readTenantCoverage(job, row, proof);
  // No rows, or none with a value (a sparse column, e.g. revenue only on purchase events): both
  // routes are NULL. The data leaves nothing to compare, so the app can't verify it; that's not a
  // failed query, and the member may confirm it.
  const count = (value: unknown) => {
    try {
      return decimal(value).value;
    } catch {
      return undefined;
    }
  };
  if (count(row.primary_rows) === 0n || count(row.populated) === 0n) {
    const reason =
      "The sampled rows have no values for this measure, so there was nothing to cross-check.";
    return {
      ...job.result,
      outcome: "skipped",
      coverage: "no-verifier",
      reason: job.result.withinTenant ? `Within one sampled tenant: ${reason}` : reason,
      proof,
    };
  }
  const comparison = compareValues(
    row.primary_value,
    row.secondary_value,
    job.tolerance ?? 0,
    Boolean(job.text),
  );
  const rows = difference(row.primary_rows, row.secondary_rows);
  const unsupportedParts =
    job.result.check === "M2" &&
    proof.sql.includes("s.parts AS parts") &&
    (!Number.isSafeInteger(Number(row.parts)) || Number(row.parts) < 2);
  const scope = scopeOf(row);
  const passed =
    comparison.agrees && (job.result.check === "M2" || rows.equal || Boolean(job.duplicateSafe));
  const merged = job.result.check === "M2" ? job.mergeSource : undefined;
  const reason = merged
    ? passed
      ? `The stored states, merged over the latest ${Number(row.groups)} groups, match ${merged.call} over ${merged.source} for the same rows.`
      : `The stored states differ from ${merged.call} over ${merged.source} for the same groups: the view may be missing rows (for example from before it was created) or count differently. Fix the view, or build this measure from ${merged.source}.`
    : unsupportedParts
      ? "Too few distinct rows for an independent sum reconciliation."
      : passed
        ? !rows.equal && job.result.check !== "M2"
          ? "The values agree; repeated rows cannot change this measure."
          : comparison.equal
            ? scope
              ? `The routes agree on the same sample of about ${scope.rows.toLocaleString("en-US")} rows, taken in sort-key order.`
              : "The complete bounded routes agree."
            : "The complete bounded routes agree within floating-point rounding."
        : job.result.check === "J1"
          ? "The join changes the measure total or multiplies its base rows; hold this relationship."
          : job.idColumn
            ? `Some ${job.idColumn} values repeat, so this count includes repeated rows such as retried events; count distinct ${job.idColumn} instead.`
            : "The verification routes disagree; review the measured difference.";
  return {
    ...job.result,
    outcome: unsupportedParts ? "skipped" : passed ? "passed" : "failed",
    // The data, not a failure, leaves no second route: one partition.
    ...(unsupportedParts ? { coverage: "no-verifier" as const } : {}),
    reason: job.result.withinTenant ? `Within one sampled tenant: ${reason}` : reason,
    rowDifference: rows.difference,
    rowImpactPercent: rows.impactPercent,
    difference: comparison.difference,
    impactPercent: comparison.impactPercent,
    ...(scope ? { scope } : {}),
    proof,
  };
}
