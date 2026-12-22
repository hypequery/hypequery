import type {
  SemanticObservation,
  UnitBinding,
  ColumnSemantics,
  Dataset,
} from "./column-semantics-types";

const NON_ADDITIVE = ["countDistinct", "avg", "min", "max", "percentile", "stddev", "variance"];

/** A name that hints at a level rather than a flow: a hint only: the measure checks read the data. */
export const semiAdditiveName = (name: string) => /balance|stock|snapshot|inventory/i.test(name);

/**
 * Whether a measure's groups can be summed, from its aggregation; `snapshot`
 * is set when the measure checks found its column as a level per entity and date.
 */
export function additivityOf(
  measure: Dataset["measures"][number],
  snapshot = false,
): Omit<ColumnSemantics["additivity"][number], "dataset" | "measure"> {
  if ("kind" in measure)
    return {
      kind: "unknown",
      basis: "metadata-hint",
      reason: "Derived rollups require independent formula analysis.",
    };
  if (measure.aggregation === "count")
    return {
      kind: "additive",
      basis: "aggregation",
      reason: "Counts add over disjoint row groups; this does not establish event identity.",
    };
  if (NON_ADDITIVE.includes(measure.aggregation))
    return {
      kind: "non-additive",
      basis: "aggregation",
      reason: "Group results cannot be summed to obtain this aggregate over their union.",
    };
  if (snapshot && measure.aggregation === "sum")
    return {
      kind: "possible-semi-additive",
      basis: "sample",
      reason:
        "The table holds one row per entity per date, so this column is a level; summing it across dates overstates it.",
    };
  return {
    kind: semiAdditiveName(measure.field) ? "possible-semi-additive" : "unknown",
    basis: "metadata-hint",
    reason:
      "Units and possible snapshot semantics require business review; names alone do not establish additivity.",
  };
}

/** Columns the measure checks found to be levels per entity and date (snapshot findings), for one table. */
export const snapshotColumns = (
  schema: {
    readonly analysis?: {
      readonly findings: readonly { kind: string; table: string; column?: string }[];
    };
  },
  table: string,
) =>
  new Set(
    (schema.analysis?.findings ?? [])
      .filter((finding) => finding.kind === "snapshot" && finding.table === table)
      .map((finding) => finding.column ?? ""),
  );

/** Whether a reviewer bound this column as the measure's unit. */
export const boundUnit = (
  bindings: readonly UnitBinding[],
  dataset: string | undefined,
  measure: string | undefined,
  column: string,
) =>
  bindings.some(
    (binding) =>
      binding.dataset === dataset && binding.measure === measure && binding.column === column,
  );

/** An observation before any query: skipped, with nothing sampled. */
export const unsampled = () => ({
  status: "skipped" as const,
  groups: [],
  sampledRows: 0,
  sampledDistinct: 0,
  truncated: false,
  variants: [],
  proof: null,
});

/** What a sampled observation says, by check; M3 is a finding only for a mixed bound unit. */
export function observedReason(
  check: SemanticObservation["check"],
  bound: boolean,
  mixed: boolean,
) {
  if (check === "M3" && bound && mixed)
    return "The reviewer-bound unit field contains more than one value in matching sampled rows. Resolve the unit definition before aggregating.";
  if (check === "M3" && bound)
    return "The bound unit field has no sampled mixed populated values. This does not establish full-table additivity.";
  if (check === "M3")
    return "Unit-like values were sampled, but their relationship to this measure is not established without a reviewer binding.";
  if (check === "M4")
    return "Counts and aggregates by stored status are observed only. Which statuses belong is a business decision.";
  return "Observed within the stated sample; this is not full-table verification.";
}
