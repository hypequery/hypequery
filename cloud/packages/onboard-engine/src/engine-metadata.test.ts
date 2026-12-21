import { describe, expect, it } from "vitest";
import { parseEngineMetadata, tableTtl } from "./engine-metadata";

describe("engine semantics from metadata", () => {
  it.each([
    ["MergeTree", "MergeTree ORDER BY id", { family: "MergeTree" }],
    [
      "ReplacingMergeTree",
      "ReplacingMergeTree(ver) ORDER BY id",
      { family: "ReplacingMergeTree", versionColumn: "ver" },
    ],
    [
      "ReplacingMergeTree",
      "ReplacingMergeTree(ver, is_deleted)",
      { family: "ReplacingMergeTree", versionColumn: "ver", deletedColumn: "is_deleted" },
    ],
    ["ReplacingMergeTree", "ReplacingMergeTree()", { family: "ReplacingMergeTree" }],
    ["ReplacingMergeTree", "ReplacingMergeTree ORDER BY id", { family: "ReplacingMergeTree" }],
    [
      "ReplicatedReplacingMergeTree",
      "ReplicatedReplacingMergeTree('/path,(x)', '{replica}', `ver`, `is_deleted`) ORDER BY id",
      { family: "ReplacingMergeTree", versionColumn: "ver", deletedColumn: "is_deleted" },
    ],
    [
      "SharedReplacingMergeTree",
      "SharedReplacingMergeTree('/clickhouse/{uuid}/{shard}', '{replica}', version, is_deleted)",
      { family: "ReplacingMergeTree", versionColumn: "version", deletedColumn: "is_deleted" },
    ],
    [
      "SharedReplacingMergeTree",
      "SharedReplacingMergeTree(version)",
      { family: "ReplacingMergeTree", versionColumn: "version" },
    ],
    [
      "SharedMergeTree",
      "SharedMergeTree('/path', '{replica}') ORDER BY id",
      { family: "MergeTree" },
    ],
    [
      "CollapsingMergeTree",
      "CollapsingMergeTree(sign)",
      { family: "CollapsingMergeTree", signColumn: "sign" },
    ],
    [
      "SharedCollapsingMergeTree",
      "SharedCollapsingMergeTree('/path', 'replica', sign)",
      { family: "CollapsingMergeTree", signColumn: "sign" },
    ],
    [
      "VersionedCollapsingMergeTree",
      "VersionedCollapsingMergeTree(sign, version)",
      { family: "VersionedCollapsingMergeTree", signColumn: "sign", versionColumn: "version" },
    ],
    [
      "SummingMergeTree",
      "SummingMergeTree((amount, tax)) ORDER BY id",
      { family: "SummingMergeTree", summingColumns: ["amount", "tax"] },
    ],
    [
      "SummingMergeTree",
      "SummingMergeTree(amount)",
      { family: "SummingMergeTree", summingColumns: ["amount"] },
    ],
    ["SummingMergeTree", "SummingMergeTree()", { family: "SummingMergeTree" }],
    ["AggregatingMergeTree", "AggregatingMergeTree()", { family: "AggregatingMergeTree" }],
    [
      "SharedAggregatingMergeTree",
      "SharedAggregatingMergeTree('/path', 'replica')",
      { family: "AggregatingMergeTree" },
    ],
    [
      "Distributed",
      "Distributed('cluster', 'analytics', 'events_local', cityHash64(tenant_id, id))",
      {
        family: "Distributed",
        distributed: {
          database: "analytics",
          table: "events_local",
          shardingKey: "cityHash64(tenant_id, id)",
        },
      },
    ],
    ["View", "View", { family: "View" }],
    ["MaterializedView", "MaterializedView", { family: "MaterializedView" }],
  ])("%s: %s", (engine, full, expected) => {
    expect(parseEngineMetadata(engine, full)).toEqual(expected);
  });

  it.each([
    "ReplacingMergeTree(ver",
    "ReplacingMergeTree('ver')",
    "ReplacingMergeTree(toUInt64(version))",
    "ReplacingMergeTree(date, (id), 8192, version)",
    "ReplacingMergeTree(ver, deleted, extra)",
    "ReplacingMergeTree(`ver` + 1)",
    "OtherEngine(ver)",
  ])("does not invent column semantics for malformed or legacy syntax: %s", (full) => {
    expect(parseEngineMetadata("ReplacingMergeTree", full)).toEqual({
      family: "ReplacingMergeTree",
    });
  });
  it("skips quoted replication paths including escapes", () => {
    expect(
      parseEngineMetadata(
        "ReplicatedReplacingMergeTree",
        "ReplicatedReplacingMergeTree('/it\\'s,(x)', 'rep''lica', ver)",
      ),
    ).toEqual({ family: "ReplacingMergeTree", versionColumn: "ver" });
  });
});

describe("table TTL", () => {
  it("keeps full TTL expressions and omits following settings", () => {
    expect(
      tableTtl(
        "MergeTree ORDER BY id TTL created_at + toIntervalDay(30) DELETE, created_at + toIntervalDay(7) TO VOLUME 'cold' SETTINGS index_granularity = 8192",
      ),
    ).toBe("created_at + toIntervalDay(30) DELETE, created_at + toIntervalDay(7) TO VOLUME 'cold'");
  });
  it("keeps quoted column names at the start of TTL", () => {
    expect(
      tableTtl("MergeTree ORDER BY id TTL `created_at` + INTERVAL 30 DAY SETTINGS x = 1"),
    ).toBe("`created_at` + INTERVAL 30 DAY");
  });
  it("does not interpret keyword-like literals or identifiers as clauses", () => {
    expect(tableTtl("MergeTree ORDER BY `TTL` COMMENT 'TTL fake'")).toBeUndefined();
    expect(
      tableTtl("MergeTree ORDER BY tuple(id, 'TTL fake') TTL at + INTERVAL 1 DAY COMMENT 'x'"),
    ).toBe("at + INTERVAL 1 DAY");
  });
  it("does not read lower-case columns named ttl or comment as clauses", () => {
    expect(tableTtl("MergeTree PARTITION BY ttl ORDER BY id")).toBeUndefined();
    expect(tableTtl("MergeTree ORDER BY id TTL comment + INTERVAL 1 DAY SETTINGS x = 1")).toBe(
      "comment + INTERVAL 1 DAY",
    );
  });
});
