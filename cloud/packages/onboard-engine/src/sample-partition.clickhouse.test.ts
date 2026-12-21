import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PARTS_QUERY } from "./introspection";

/**
 * The 2026-11-02 re-test: `hq_feedback.responses` had 7 late rows in its most
 * recently modified month, so every sample of it was 7 rows.
 */
describe.skipIf(!process.env.CLICKHOUSE_LOCAL_BINARY)("sampled partition choice", () => {
  it("prefers a recent partition with enough rows over a trickle of late rows", () => {
    const directory = mkdtempSync(join(tmpdir(), "hq-sample-partition-"));
    try {
      const output = execFileSync(
        process.env.CLICKHOUSE_LOCAL_BINARY!,
        [
          "local",
          "--path",
          directory,
          "--multiquery",
          "--query",
          `CREATE TABLE responses (d Date, v UInt32) ENGINE = MergeTree PARTITION BY toYYYYMM(d) ORDER BY d;
           CREATE TABLE tiny (d Date) ENGINE = MergeTree PARTITION BY toYYYYMM(d) ORDER BY d;
           INSERT INTO responses SELECT toDate('2025-09-01') + number % 28, number FROM numbers(5000);
           INSERT INTO tiny VALUES ('2025-01-01');
           SELECT sleep(1) FORMAT Null;
           INSERT INTO responses SELECT toDate('2025-10-01'), number FROM numbers(7);
           INSERT INTO tiny VALUES ('2025-02-01');
           ${PARTS_QUERY}`,
        ],
        { encoding: "utf8" },
      );
      const rows = output
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { table: string; recent_partition_id: string });
      expect(rows.map((row) => [row.table, row.recent_partition_id])).toEqual([
        ["responses", "202509"],
        // No partition is large enough, so the most recently modified one is used.
        ["tiny", "202502"],
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
