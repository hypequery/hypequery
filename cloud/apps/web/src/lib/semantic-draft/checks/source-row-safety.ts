import type { DiscoveredSchema, DiscoveredTable } from "@hypequery/onboard-engine/introspection";
import { resolveTableName, schemaDatabases } from "@hypequery/onboard-engine/table-ref";
import { mergeableStateOf, simpleAggregateOf } from "@hypequery/onboard-engine/field-type";

const UNSAFE_AGGREGATIONS = new Set(["sum", "count", "avg"]);
const REASONS: Readonly<Record<string, string>> = {
  ReplacingMergeTree: "can keep several versions of the same record, including deleted records",
  CollapsingMergeTree: "can keep rows that cancel each other out",
  VersionedCollapsingMergeTree: "can keep different versions of rows that cancel each other out",
  SummingMergeTree: "stores partial totals that are combined during background merges",
  AggregatingMergeTree:
    "stores aggregate states that must be combined before they can be counted or averaged",
};

/** Resolve only Distributed targets in the allowed databases that discovery actually found. */
function sourceTable(schema: DiscoveredSchema, source: string): DiscoveredTable | undefined {
  const seen = new Set<string>();
  let table = schema.tables.find((item) => item.name === source);
  while (table) {
    if (seen.has(table.name)) return undefined;
    seen.add(table.name);
    const distributed = table.engineMetadata?.distributed;
    const target =
      distributed &&
      resolveTableName(
        `${distributed.database}.${distributed.table}`,
        schema.database,
        schema.database,
        schemaDatabases(schema),
      );
    if (!target) return table;
    table = schema.tables.find((item) => item.name === target);
  }
  return undefined;
}

/** Engines whose versions FINAL resolves; reading current rows makes their totals safe. */
const RESOLVED_BY_FINAL = new Set([
  "ReplacingMergeTree",
  "CollapsingMergeTree",
  "VersionedCollapsingMergeTree",
]);

/** Raw totals over these engines are not business totals unless the source is resolved. */
export function sourceRowSafetyIssue(
  schema: DiscoveredSchema,
  source: string,
  measure: string,
  aggregation: string,
  /** The measured column, when the measure reads one. */
  column?: string | null,
  /** The dataset reads current rows (`rowResolution`), with FINAL. */
  resolved = false,
): string | undefined {
  if (!UNSAFE_AGGREGATIONS.has(aggregation)) return undefined;
  const table = sourceTable(schema, source);
  if (!table?.engine) return undefined;
  // Summing a SimpleAggregateFunction(sum, T) column over unmerged rows gives the merged total.
  const simple = simpleAggregateOf(table.columns.find((item) => item.name === column)?.type ?? "");
  if (simple && simple.fn === aggregation) return undefined;
  const family = table.engine.replace(/^(?:Shared|Replicated)/, "");
  if (resolved && RESOLVED_BY_FINAL.has(family)) return undefined;
  // Stored states aren't values: the fix is a merge measure, not waiting.
  const state = mergeableStateOf(table.columns.find((item) => item.name === column)?.type ?? "");
  if (state)
    return `"${table.name}" stores ${state} states in "${column}", so ${aggregation} over it isn't a business number. Make "${measure}" a merge measure over that column instead.`;
  const reason = REASONS[family];
  if (!reason) return undefined;
  const effect =
    aggregation === "count" ? "the count" : aggregation === "avg" ? "the average" : "the total";
  return `"${table.name}" ${reason}, so ${effect} for "${measure}" can change without the business data changing. Hold this measure until hypequery can read resolved rows; a filter alone does not resolve the source.`;
}
