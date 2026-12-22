import { execFileSync } from "node:child_process";
import { it, expect } from "vitest";
import { historySampleSql, analyseQueryHistoryRows } from "./query-history";
const container = process.env.QUERY_HISTORY_CLICKHOUSE_CONTAINER;
it.skipIf(!container)(
  "executes bounded history SQL on ClickHouse and sanitizes real log rows",
  async () => {
    const database = `history_${Date.now()}`;
    const query = (sql: string, db = "default") =>
      execFileSync(
        "docker",
        [
          "exec",
          container!,
          "clickhouse-client",
          "--host",
          "127.0.0.1",
          "--database",
          db,
          "--multiquery",
          "--query",
          sql,
        ],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
    try {
      query(
        `CREATE DATABASE ${database}; CREATE TABLE ${database}.orders (id UInt64, amount UInt64, status String) ENGINE=MergeTree ORDER BY id; INSERT INTO ${database}.orders VALUES (1,12,'paid');`,
      );
      expect(
        query(
          "SELECT sum(amount) FROM orders WHERE status='paid'; SELECT id FROM orders WHERE status='person@example.com'",
          database,
        ),
      ).toContain("12");
      expect(query("SELECT currentDatabase()", database).trim()).toBe(database);
      query("SYSTEM FLUSH LOGS");
      // QueryFinish insertion is asynchronous even after the client exits. Flush/re-read
      // within a fixed fixture-only budget rather than assuming immediate visibility.
      let rows: Record<string, unknown>[] = [];
      for (let attempt = 0; attempt < 5; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        query("SYSTEM FLUSH LOGS");
        rows = query(historySampleSql([]), database)
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line));
        if (
          rows.some((row) => String(row.query).includes("sum(amount) FROM orders")) &&
          rows.some((row) => String(row.query).includes("person@example.com"))
        )
          break;
      }
      expect(rows.length).toBeGreaterThanOrEqual(2);
      const schema = {
        database,
        truncated: false,
        tables: [
          {
            name: "orders",
            supported: true,
            comment: "",
            columns: ["id", "amount", "status"].map((name) => ({
              name,
              type: "UInt64",
              supported: true,
              comment: "",
            })),
          },
        ],
      };
      const result = analyseQueryHistoryRows(
        schema,
        { enabled: true, revision: 1, connectionFingerprint: "fixture", serviceAccounts: [] },
        rows,
      );
      expect(result.scope.kept).toBeGreaterThanOrEqual(1);
      expect(result.scope.dropped).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(result)).not.toContain("person@example.com");
      expect(JSON.stringify(result)).not.toContain("paid");
    } finally {
      query(`DROP DATABASE IF EXISTS ${database}`);
    }
  },
  15000,
);
