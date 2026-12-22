// Browser-safe: the setup table picker uses this before any analysis runs.
import type { DiscoveredSchema, DiscoveredTable } from "@hypequery/onboard-engine/introspection";
import { mergeableStateOf } from "@hypequery/onboard-engine/field-type";
import { rowResolutionFor } from "@hypequery/onboard-engine/row-resolution";
import { notIncludedReason } from "./not-included-reasons";

const VERSIONED = new Set([
  "ReplacingMergeTree",
  "CollapsingMergeTree",
  "VersionedCollapsingMergeTree",
]);

/**
 * Why the app can't model this table yet, read from its engine and columns
 * alone, so setup can say so before the member picks it. Stored aggregate
 * states are read with merge measures, unless none of them can be merged
 * (parametric states such as `quantile(0.9)`); a versioned table is modelled as
 * current rows unless its sign or deletion column couldn't be read.
 */
export function tableBlocker(table: DiscoveredTable): string | undefined {
  const family =
    table.engineMetadata?.family ?? table.engine?.replace(/^(?:Shared|Replicated)/, "");
  const states = table.columns.filter((column) => column.type.startsWith("AggregateFunction("));
  if (states.length && !states.some((column) => mergeableStateOf(column.type)))
    return notIncludedReason("aggregate-state");
  if (VERSIONED.has(family ?? "") && !rowResolutionFor(table))
    return notIncludedReason("versioned");
  return undefined;
}

/**
 * A materialized view that writes into another discovered table (`TO table`)
 * holds no rows of its own: its data is that table's, so it isn't offered.
 */
export function feedsDiscoveredTable(schema: DiscoveredSchema, table: DiscoveredTable) {
  const target = table.engineMetadata?.target;
  return Boolean(target && schema.tables.some((item) => item.name === target));
}
