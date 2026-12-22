import type { DiscoveredTable } from "./introspection";

export type SampleScope = {
  /**
   * "key-sample": keys whose hash is 0 modulo `modulus`, from every
   * partition, so a value that only some periods carry is still sampled.
   * "row-sample": rows whose position (or, after FINAL, sorting key)
   * hashes to 0 modulo `modulus`, from the whole table, so every tenant and a
   * key with few values are represented as often as they occur.
   */
  kind: "recent-partition" | "bounded-rows" | "key-sample" | "row-sample";
  partitionId?: string;
  modulus?: number;
  /** Modification recency may identify a backfilled partition, not the latest event period. */
  partitionSelection?: "most-recently-modified";
  maxRows: number;
  maxKeys?: number;
};
export const SAMPLE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
export const quoteSampleIdentifier = (name: string) => {
  if (!SAMPLE_IDENTIFIER.test(name)) throw new Error("Unsupported identifier");
  return `\`${name}\``;
};

/** Metadata expressions are never executed. Only a validated partition id is interpolated. */
export function recentSampleScope(
  table: DiscoveredTable,
  maxRows: number,
): SampleScope | undefined {
  if (!table.partitionKey) return { kind: "bounded-rows", maxRows };
  if (!table.recentPartitionId || !/^[A-Za-z0-9_-]{1,128}$/.test(table.recentPartitionId))
    return undefined;
  return {
    kind: "recent-partition",
    partitionId: table.recentPartitionId,
    partitionSelection: "most-recently-modified",
    maxRows,
  };
}
export function sampleWhere(scope: SampleScope) {
  if (scope.partitionId && !/^[A-Za-z0-9_-]{1,128}$/.test(scope.partitionId))
    throw new Error("Unsupported partition id");
  return scope.partitionId ? `_partition_id = '${scope.partitionId}'` : "1";
}

/** Sorting keys are entity keys only for version-resolving engines, never ordinary MergeTree. */
export function grainKeyColumns(table: DiscoveredTable): string[] {
  const names =
    table.sortingKey
      ?.trim()
      .replace(/^tuple\((.*)\)$/, "$1")
      .split(",")
      .map((name) => name.trim().replace(/^`([A-Za-z_][A-Za-z0-9_]*)`$/, "$1")) ?? [];
  return names.length > 0 &&
    names.length <= 8 &&
    names.every(
      (name) =>
        SAMPLE_IDENTIFIER.test(name) &&
        table.columns.some((column) => column.name === name && column.supported),
    )
    ? [...new Set(names)]
    : [];
}
