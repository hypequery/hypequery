import { describe, expect, it } from "vitest";
import type { DiscoveredTable } from "./introspection";
import { rowResolutionFor } from "./row-resolution";

const table = (engine: string, engineMetadata?: DiscoveredTable["engineMetadata"]) =>
  ({
    name: "t",
    supported: true,
    comment: "",
    engine,
    engineMetadata,
    columns: [],
  }) as DiscoveredTable;

describe("rowResolutionFor", () => {
  it("reads current rows from the engine's own rules", () => {
    expect(
      rowResolutionFor(
        table("ReplicatedReplacingMergeTree", {
          family: "ReplacingMergeTree",
          versionColumn: "version",
          deletedColumn: "is_deleted",
        }),
      ),
    ).toEqual({ kind: "final", engine: "replacing", deletedColumn: "is_deleted" });
    expect(rowResolutionFor(table("ReplacingMergeTree"))).toEqual({
      kind: "final",
      engine: "replacing",
    });
    expect(
      rowResolutionFor(
        table("VersionedCollapsingMergeTree", {
          family: "VersionedCollapsingMergeTree",
          signColumn: "sign",
          versionColumn: "v",
        }),
      ),
    ).toEqual({ kind: "final", engine: "versioned-collapsing", signColumn: "sign" });
  });
  it("leaves plain, aggregating and unreadable collapsing tables unresolved", () => {
    expect(rowResolutionFor(table("MergeTree"))).toBeUndefined();
    expect(rowResolutionFor(table("AggregatingMergeTree"))).toBeUndefined();
    expect(
      rowResolutionFor(table("CollapsingMergeTree", { family: "CollapsingMergeTree" })),
    ).toBeUndefined();
  });
});
