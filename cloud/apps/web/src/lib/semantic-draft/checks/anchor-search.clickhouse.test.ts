import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createPortableSemanticExecutor } from "@hypequery/datasets";
import { createDeploymentSemanticDataPlane } from "@hypequery/deployment";
import { contract, anchor, binding } from "./anchor-search.fixture";
import { searchAnchor } from "./anchor-search";

// Exercise the ClickHouse query builder shipped by the executor, using a task-owned local adapter.
const executorRequire = createRequire(
  new URL("../../../../../executor/package.json", import.meta.url),
);
const { createQueryBuilder } = executorRequire("@hypequery/clickhouse") as {
  createQueryBuilder: (
    input: unknown,
  ) => Parameters<typeof createPortableSemanticExecutor>[0]["queryBuilder"];
};
describe.skipIf(!process.env.CLICKHOUSE_LOCAL_BINARY)(
  "anchor comparisons through the portable semantic data plane on real ClickHouse",
  () => {
    it.each([
      ["DateTime('UTC')", "2026-10-01T00:00:00Z", "2026-11-01T00:00:00Z", "00:00:00"],
      [
        "DateTime('Asia/Tokyo')",
        "2026-10-01T09:00:00+09:00",
        "2026-11-01T09:00:00+09:00",
        "09:00:00",
      ],
      [
        "DateTime64(3, 'America/New_York')",
        "2026-10-01T00:00:00Z",
        "2026-11-01T00:00:00Z",
        "20:00:00",
      ],
      [
        "DateTime64(9, 'UTC')",
        "2026-10-01T00:00:00.123456789Z",
        "2026-11-01T00:00:00.123456789Z",
        "00:00:00.123456789",
      ],
    ])(
      "measures bounded baseline and status/net/time alternatives with %s",
      async (type, from, to, time) => {
        const directory = mkdtempSync(join(tmpdir(), "hq-anchor-fixture-"));
        const execute = (sql: string) =>
          execFileSync(
            process.env.CLICKHOUSE_LOCAL_BINARY!,
            ["local", "--path", directory, "--multiquery", "--query", sql],
            { encoding: "utf8", timeout: 10_000 },
          );
        try {
          const local = (day: string) => {
            const date = type.includes("New_York")
              ? new Date(Date.parse(day + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10)
              : day;
            return date + " " + time;
          };
          execute(
            `CREATE TABLE orders (created_at ${type}, ingested_at ${type}, status String, amount Decimal(18,2), net_amount Decimal(18,2)) ENGINE=MergeTree ORDER BY created_at;
           INSERT INTO orders VALUES ('${local("2026-10-05")}','${local("2026-10-06")}','paid',100,90),('${local("2026-10-07")}','${local("2026-11-01")}','cancelled',20,10),('${local("2026-11-01")}','${local("2026-11-02")}','paid',500,450);`,
          );
          const portable = createPortableSemanticExecutor({
            queryBuilder: createQueryBuilder({
              adapter: {
                name: "local-fixture",
                query: async (sql: string, params: unknown[] = []) => {
                  let index = 0;
                  const rendered = sql.replace(/\?/g, () => {
                    const value = params[index++];
                    if (typeof value === "number") return String(value);
                    if (typeof value !== "string") throw new Error("Unexpected fixture parameter");
                    return "'" + value.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
                  });
                  return execute(rendered + " FORMAT JSONEachRow")
                    .trim()
                    .split("\n")
                    .filter(Boolean)
                    .map((line) => JSON.parse(line));
                },
              },
            }),
          });
          const plane = createDeploymentSemanticDataPlane({
            deployment: contract,
            activationRevision: "a".repeat(64),
            authenticate: async () => ({ subject: "fixture-member", roles: [], scopes: [] }),
            execute: portable,
            limits: { maxRows: 1, deadlineMs: 5000 },
          });
          const failures: unknown[] = [];
          const report = await searchAnchor({
            contract,
            anchor,
            binding: { ...binding, from, to },
            releaseIdentity: "fixture",
            runQuery: async (dataset, query) => {
              try {
                const result = await plane.invoke({
                  invocation: {
                    kind: "hypequery-semantic-invocation",
                    version: 1,
                    target: { project: "fixture:analytics", environment: "production" },
                    activationRevision: "a".repeat(64),
                    operation: { kind: "dataset", dataset, ...(query as object) },
                  },
                });
                return { ok: true, rows: result.data };
              } catch (error) {
                failures.push(error);
                throw error;
              }
            },
          });
          expect(failures).toEqual([]);
          expect(report.baseline).toMatchObject({ status: "measured", value: 120, delta: 20 });
          expect(report.variants[0]).toMatchObject({
            status: "measured",
            value: 100,
            withinTolerance: true,
          });
          expect(report.variants[1]).toMatchObject({
            status: "measured",
            value: 100,
            withinTolerance: true,
          });
          expect(report.variants[2]).toMatchObject({
            status: "measured",
            value: 100,
            withinTolerance: true,
          });
          expect(report.outcome).toBe("mismatch");
          const fraction = type.includes("DateTime64(9") ? ".123456789" : "";
          const precise = await searchAnchor({
            contract,
            anchor,
            binding: {
              ...binding,
              from: `2026-10-05T00:00:00${fraction}Z`,
              to: `2026-10-05T00:00:00${fraction ? ".123456790" : ".000000001"}Z`,
            },
            releaseIdentity: "fixture-fraction",
            runQuery: async (dataset, query) => {
              const result = await plane.invoke({
                invocation: {
                  kind: "hypequery-semantic-invocation",
                  version: 1,
                  target: { project: "fixture:analytics", environment: "production" },
                  activationRevision: "a".repeat(64),
                  operation: { kind: "dataset", dataset, ...(query as object) },
                },
              });
              return { ok: true, rows: result.data };
            },
          });
          expect(precise.baseline).toMatchObject({
            status: "measured",
            value: 100,
            withinTolerance: true,
          });
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      },
      30_000,
    );
  },
);
