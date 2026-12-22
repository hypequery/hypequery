import { describe, expect, it, vi } from "vitest";
import type { DiscoveredSchema, DiscoveredTable } from "@hypequery/onboard-engine/introspection";
import {
  duplicateExplanationSql,
  GRAIN_CHECK_LIMITS,
  runGrainChecks,
  versionResolutionSql,
  withGrainFindings,
} from "@hypequery/onboard-engine/grain-checks";
import { heldMeasureIssues } from "@/lib/semantic-draft/checks/held-measure-issues";
import { validateProtocolDeploymentContract } from "@hypequery/protocol";
import { recentSampleScope } from "@hypequery/onboard-engine/bounded-sample";
const table: DiscoveredTable = {
  name: "users",
  supported: true,
  comment: "",
  engine: "ReplacingMergeTree",
  engineMetadata: {
    family: "ReplacingMergeTree",
    versionColumn: "version",
    deletedColumn: "deleted",
  },
  sortingKey: "id",
  partitionKey: "toYYYYMM(at)",
  recentPartitionId: "202610",
  columns: ["id", "version", "deleted", "name"].map((name) => ({
    name,
    supported: true,
    type: name === "name" ? "String" : "UInt64",
    comment: "",
  })),
};
const schema: DiscoveredSchema = { database: "db", tables: [table], truncated: false };
const g2 = {
  sampled_rows: 4,
  unique_keys: 2,
  duplicate_groups: 2,
  varies_0: 0,
  varies_1: 2,
  varies_2: 1,
  varies_3: 1,
  examples: [
    ["1", "1", "0", "private@example.test"],
    ["1", "2", "1", "private@example.test"],
  ],
};
const g3 = {
  raw_rows: 4,
  raw_keys: 2,
  resolved_rows: 2,
  resolved_keys: 2,
  raw_live_keys: 2,
  resolved_live_keys: 1,
};
const query = () =>
  vi.fn().mockResolvedValueOnce(JSON.stringify(g2)).mockResolvedValueOnce(JSON.stringify(g3));
describe("bounded grain verification", () => {
  it("does not hold ordinary MergeTree sums for non-applicable entity checks, while versioned failures stay held", async () => {
    const model = validateProtocolDeploymentContract({
      kind: "hypequery-deployment",
      version: 2,
      datasets: [
        {
          name: "users",
          source: "users",
          tenant: { kind: "not-required" },
          dimensions: [],
          measures: [{ name: "total", aggregation: "sum", field: "id", filters: [] }],
          filters: [],
          relationships: [],
        },
      ],
    });
    const ordinary = {
      ...schema,
      tables: [{ ...table, engine: "MergeTree", engineMetadata: { family: "MergeTree" } }],
    };
    const checks = await runGrainChecks(ordinary, ["users"], vi.fn());
    expect(checks.every((check) => check.applicable === false)).toBe(true);
    expect(heldMeasureIssues(model, [], withGrainFindings(ordinary, checks))).toEqual([]);
    const unsupported = await runGrainChecks(
      schema,
      ["users"],
      vi.fn().mockRejectedValue(new Error("denied")),
    );
    expect(heldMeasureIssues(model, [], withGrainFindings(schema, unsupported))).toHaveLength(1);
  });

  it("never treats an empty sample or cohort as verified", async () => {
    const q = vi
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({
          sampled_rows: 0,
          unique_keys: 0,
          duplicate_groups: 0,
          varies_0: 0,
          varies_1: 0,
          varies_2: 0,
          varies_3: 0,
          examples: [],
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          raw_rows: 0,
          raw_keys: 0,
          resolved_rows: 0,
          resolved_keys: 0,
          raw_live_keys: 0,
          resolved_live_keys: 0,
        }),
      );
    expect((await runGrainChecks(schema, ["users"], q)).map((item) => item.status)).toEqual([
      "skipped",
      "skipped",
    ]);
  });

  it("measures duplicate column variation and proves stale keys survive a raw soft-delete filter", async () => {
    const sql = query();
    const checks = await runGrainChecks(schema, ["users"], sql);
    expect(checks.map((item) => item.status)).toEqual(["finding", "finding"]);
    expect(checks[0]?.summary).toContain("version varies");
    expect(checks[0]?.examples?.rows[0]).toContain("private@example.test");
    expect(checks[1]?.proof?.result.stale_live_keys).toBe(1);
    expect(checks[1]?.summary).toContain("1 keys survive");
    expect(
      checks.every((check) => check.scope.partitionId === "202610" && Boolean(check.checkedAt)),
    ).toBe(true);
    expect(sql.mock.calls[0]?.[0]).toContain("_partition_id = '202610'");
    expect(sql.mock.calls[1]?.[0]).toContain("FINAL");
    expect(sql.mock.calls[1]?.[0]).toContain("LIMIT 10001");
    expect(sql.mock.calls[1]?.[0]).toContain("LIMIT 100");
  });
  it("keeps cause explicitly unknown when measured version variation does not explain duplicate groups", async () => {
    const q = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ ...g2, varies_1: 0 }))
      .mockResolvedValueOnce(JSON.stringify(g3));
    const checks = await runGrainChecks(schema, ["users"], q);
    expect(checks[0]?.summary).toContain("cause remains unknown");
  });
  it("never substitutes oldest rows when a partition key exists without recent-partition metadata", async () => {
    const q = vi.fn();
    const checks = await runGrainChecks(
      { ...schema, tables: [{ ...table, recentPartitionId: undefined }] },
      ["users"],
      q,
    );
    expect(q).not.toHaveBeenCalled();
    expect(
      checks.every((check) => check.status === "skipped" && check.reason?.includes("oldest")),
    ).toBe(true);
  });
  it("does not execute unsafe schema expressions, non-entity sorting keys, or invented engine semantics", async () => {
    for (const changed of [
      { sortingKey: "cityHash64(id)" },
      { name: "users`;DROP" },
      { engine: "MergeTree" },
    ]) {
      const q = vi.fn();
      const t = { ...table, ...changed };
      expect(
        (await runGrainChecks({ ...schema, tables: [t] }, [t.name], q)).every(
          (check) => check.status === "skipped",
        ),
      ).toBe(true);
      expect(q).not.toHaveBeenCalled();
    }
    const q = vi.fn().mockResolvedValue(JSON.stringify(g2));
    const checks = await runGrainChecks(
      { ...schema, tables: [{ ...table, engineMetadata: { family: "ReplacingMergeTree" } }] },
      ["users"],
      q,
    );
    expect(checks[1]?.status).toBe("skipped");
  });
  it("caps the cohort and treats exceeded/invalid counts or denied probes as skipped", async () => {
    for (const response of [
      JSON.stringify({ ...g3, raw_rows: 10001 }),
      JSON.stringify({ ...g3, raw_keys: 101 }),
      JSON.stringify({ ...g3, resolved_rows: 10 }),
      "bad-result",
    ]) {
      const q = vi.fn().mockResolvedValueOnce(JSON.stringify(g2)).mockResolvedValueOnce(response);
      expect((await runGrainChecks(schema, ["users"], q))[1]?.status).toBe("skipped");
    }
    expect(
      (
        await runGrainChecks(schema, ["users"], vi.fn().mockRejectedValue(new Error("denied")))
      ).every((check) => check.status === "skipped"),
    ).toBe(true);
  });
  it("does not claim a sample with no duplicates verifies the table or a measure", async () => {
    const q = vi
      .fn()
      .mockResolvedValueOnce(
        JSON.stringify({
          ...g2,
          duplicate_groups: 0,
          unique_keys: 4,
          varies_0: 0,
          varies_1: 0,
          varies_2: 0,
          varies_3: 0,
          examples: [],
        }),
      )
      .mockResolvedValueOnce(JSON.stringify({ ...g3, raw_rows: 2, raw_live_keys: 1 }));
    const checks = await runGrainChecks(schema, ["users"], q);
    expect(checks.map((check) => check.status)).toEqual(["passed", "passed"]);
    expect(checks[0]?.summary).toContain("whole table remains unverified");
    expect(checks[1]?.summary).toContain("does not verify the whole table");
  });
  it("stops at the wall-clock deadline and records both unfinished cells", async () => {
    let time = 0;
    const q = vi.fn().mockImplementation(async () => {
      time += GRAIN_CHECK_LIMITS.deadlineMs;
      return JSON.stringify(g2);
    });
    const checks = await runGrainChecks(schema, ["users", "missing"], q, () => time);
    expect(q).toHaveBeenCalledTimes(1);
    expect(checks.filter((check) => check.status === "skipped")).toHaveLength(3);
  });
  it("keeps raw rows only in the explicit example field and proof only in the customer schema", async () => {
    const checks = await runGrainChecks(schema, ["users"], query());
    const next = withGrainFindings(schema, checks);
    expect(next.grainChecks).toEqual(checks);
    expect(next.analysis?.findings).toHaveLength(2);
    expect(next.analysis?.findings[0]?.finding).not.toContain("private@example.test");
    expect(next.analysis?.findings[0]?.proof?.sql).toContain("SELECT");
  });
  it("returns no scope for untrusted partition metadata", () => {
    expect(recentSampleScope({ ...table, recentPartitionId: "x' OR 1" }, 100)).toBeUndefined();
    expect(
      duplicateExplanationSql(table, {
        kind: "recent-partition",
        partitionId: "202610",
        maxRows: 10000,
      }),
    ).toContain("groupArrayIf(5)");
    expect(versionResolutionSql(table, { kind: "bounded-rows", maxRows: 10000 })).not.toContain(
      "WHERE `deleted`",
    );
  });
  describe("M6 repeated event ids", () => {
    const events: DiscoveredTable = {
      name: "events",
      supported: true,
      comment: "",
      engine: "MergeTree",
      engineMetadata: { family: "MergeTree" },
      sortingKey: "event_time",
      partitionKey: "toYYYYMM(event_time)",
      recentPartitionId: "202610",
      columns: ["event_id", "event_time", "user_id"].map((name) => ({
        name,
        supported: true,
        type: "String",
        comment: "",
      })),
    };
    const eventSchema: DiscoveredSchema = { database: "db", tables: [events], truncated: false };
    it("records the repeated share as a finding and a distinct-count default", async () => {
      const q = vi.fn().mockResolvedValue(JSON.stringify({ sampled_rows: 1000, unique_ids: 996 }));
      const checks = await runGrainChecks(eventSchema, ["events"], q);
      const m6 = checks.find((check) => check.id === "M6");
      expect(q.mock.calls[0]?.[0]).toBe(
        "SELECT count() AS sampled_rows, uniqExact(id) AS unique_ids FROM (SELECT `event_id` AS id FROM `events` WHERE _partition_id = '202610' AND isNotNull(`event_id`) LIMIT 10000) FORMAT JSONEachRow",
      );
      expect(m6).toMatchObject({
        applicable: true,
        status: "finding",
        proof: { result: { repeated_rows: 4, repeated_share_percent: 0.4 } },
      });
      expect(m6?.summary).toContain("4 of 1000 sampled events rows (0.4%) repeat an event_id");
      const finding = withGrainFindings(eventSchema, checks).analysis?.findings[0];
      expect(finding).toMatchObject({
        id: "grain:M6:events",
        proposedDefault: "Count events as distinct event ids, not rows.",
      });
    });
    it("passes when every id is distinct and skips tables without an event id", async () => {
      const q = vi.fn().mockResolvedValue(JSON.stringify({ sampled_rows: 50, unique_ids: 50 }));
      const passed = await runGrainChecks(eventSchema, ["events"], q);
      expect(passed.find((check) => check.id === "M6")?.status).toBe("passed");
      expect(withGrainFindings(eventSchema, passed).analysis?.findings).toEqual([]);
      const orders = { ...events, name: "orders" };
      const none = await runGrainChecks({ ...eventSchema, tables: [orders] }, ["orders"], vi.fn());
      expect(none.some((check) => check.id === "M6")).toBe(false);
    });
    it("rejects impossible counts", async () => {
      const q = vi.fn().mockResolvedValue(JSON.stringify({ sampled_rows: 5, unique_ids: 6 }));
      const checks = await runGrainChecks(eventSchema, ["events"], q);
      expect(checks.find((check) => check.id === "M6")?.status).toBe("skipped");
    });
  });
});
