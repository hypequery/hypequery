import type { ProtocolDatasetSource } from "@hypequery/protocol";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";

/**
 * What the UI shows for an RFC 0028 SQL source. The app doesn't author or check
 * SQL-sourced datasets yet, so it shows this label, never the SQL.
 */
export const SQL_SOURCE_LABEL = "SQL source";

/** A dataset's source for display: its table, or `SQL source`. */
export function sourceLabel(source: ProtocolDatasetSource): string {
  return typeof source === "string" ? source : SQL_SOURCE_LABEL;
}

/** The distinct tables some datasets read, in order. SQL-sourced datasets read no table and are skipped. */
export function datasetTables(
  datasets: readonly { readonly source: ProtocolDatasetSource }[],
): string[] {
  return [...new Set(datasets.flatMap((dataset) => tableSourceOf(dataset) ?? []))];
}
