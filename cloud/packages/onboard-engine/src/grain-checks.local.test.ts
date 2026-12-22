import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runGrainChecks } from "./grain-checks";
import type { DiscoveredTable } from "./introspection";

describe.skipIf(!process.env.CLICKHOUSE_LOCAL_BINARY)("grain SQL on real ClickHouse local", () => {
  it("detects historical versions, a soft-deleted key that survives a raw filter and excludes older partitions", async () => {
    const directory = mkdtempSync(join(tmpdir(), "hq-grain-"));
    const table: DiscoveredTable = {
      name: "users",
      supported: true,
      comment: "",
      sortingKey: "id",
      partitionKey: "month",
      recentPartitionId: "202610",
      engine: "ReplacingMergeTree",
      engineMetadata: {
        family: "ReplacingMergeTree",
        versionColumn: "version",
        deletedColumn: "deleted",
      },
      columns: ["id", "version", "deleted", "month"].map((name) => ({
        name,
        supported: true,
        comment: "",
        type: "UInt64",
      })),
    };
    try {
      execFileSync(
        process.env.CLICKHOUSE_LOCAL_BINARY!,
        [
          "local",
          "--path",
          directory,
          "--multiquery",
          "--query",
          "CREATE TABLE users (id UInt64, version UInt64, deleted UInt8, month UInt32) ENGINE = ReplacingMergeTree(version, deleted) PARTITION BY month ORDER BY id; SET optimize_on_insert = 0; INSERT INTO users VALUES (1,1,0,202610),(1,2,1,202610),(2,1,0,202610),(2,2,0,202610),(9,1,0,202001),(9,2,0,202001);",
        ],
        { encoding: "utf8" },
      );
      const checks = await runGrainChecks(
        { database: "default", tables: [table], truncated: false },
        ["users"],
        async (sql) =>
          execFileSync(
            process.env.CLICKHOUSE_LOCAL_BINARY!,
            ["local", "--path", directory, "--query", sql],
            { encoding: "utf8" },
          ),
      );
      expect(checks[0]?.status).toBe("finding");
      expect(checks[0]?.proof?.result.sampled_rows).toBe(4);
      expect(checks[1]?.status).toBe("finding");
      expect(checks[1]?.proof?.result.raw_rows).toBe(4);
      expect(checks[1]?.proof?.result.resolved_live_keys).toBe(1);
      expect(checks[1]?.proof?.result.stale_live_keys).toBe(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it("counts only positive-sign survivors after Collapsing FINAL", async () => {
    const directory = mkdtempSync(join(tmpdir(), "hq-grain-sign-"));
    const table: DiscoveredTable = {
      name: "changes",
      supported: true,
      comment: "",
      sortingKey: "id",
      engine: "CollapsingMergeTree",
      engineMetadata: { family: "CollapsingMergeTree", signColumn: "sign" },
      columns: ["id", "sign"].map((name) => ({
        name,
        supported: true,
        comment: "",
        type: name === "sign" ? "Int8" : "UInt64",
      })),
    };
    const execute = (sql: string) =>
      execFileSync(
        process.env.CLICKHOUSE_LOCAL_BINARY!,
        ["local", "--path", directory, "--multiquery", "--query", sql],
        { encoding: "utf8" },
      );
    try {
      execute(
        "CREATE TABLE changes (id UInt64, sign Int8) ENGINE = CollapsingMergeTree(sign) ORDER BY id; SET optimize_on_insert = 0; INSERT INTO changes VALUES (1,1),(1,-1),(2,1),(3,-1);",
      );
      const checks = await runGrainChecks(
        { database: "default", tables: [table], truncated: false },
        ["changes"],
        async (sql) => execute(sql),
      );
      expect(checks[1]?.status).toBe("finding");
      expect(checks[1]?.proof?.result).toMatchObject({
        raw_rows: 4,
        resolved_rows: 1,
        raw_live_keys: 2,
        resolved_live_keys: 1,
        resolved_negative_rows: 0,
      });
      expect(checks[1]?.summary).toContain("0 unmatched negative rows");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
