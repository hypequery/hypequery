import { parseProtocolIdentifier, type ProtocolRowResolution } from "@hypequery/protocol";
import type { DiscoveredTable } from "./introspection";

const familyOf = (table: DiscoveredTable) =>
  table.engineMetadata?.family ?? table.engine?.replace(/^(?:Shared|Replicated)/, "");

/** A column name the contract accepts, or undefined when it isn't a plain identifier. */
function identifier(name: string | undefined) {
  if (!name) return undefined;
  try {
    return parseProtocolIdentifier(name);
  } catch {
    return undefined;
  }
}

/**
 * How a dataset over this table reads current rows (Core RFC 0021): the
 * table's own engine rules, read from its metadata, never from the model. A
 * ReplacingMergeTree keeps the latest version per key and drops keys whose
 * latest version is deleted; a collapsing engine keeps uncancelled rows, which
 * needs its sign column. Unset for every other engine, or when a needed column
 * couldn't be read, so such tables stay held rather than counted raw.
 */
export function rowResolutionFor(table: DiscoveredTable): ProtocolRowResolution | undefined {
  const metadata = table.engineMetadata;
  switch (familyOf(table)) {
    case "ReplacingMergeTree": {
      if (metadata?.deletedColumn && !identifier(metadata.deletedColumn)) return undefined;
      const deletedColumn = identifier(metadata?.deletedColumn);
      return { kind: "final", engine: "replacing", ...(deletedColumn ? { deletedColumn } : {}) };
    }
    case "CollapsingMergeTree":
    case "VersionedCollapsingMergeTree": {
      const signColumn = identifier(metadata?.signColumn);
      if (!signColumn) return undefined;
      return {
        kind: "final",
        engine: familyOf(table) === "CollapsingMergeTree" ? "collapsing" : "versioned-collapsing",
        signColumn,
      };
    }
    default:
      return undefined;
  }
}
