import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPortableSemanticExecutor } from "@hypequery/datasets";
import { createDeploymentSemanticDataPlane } from "@hypequery/deployment";
import { validateProtocolDeploymentContractAtLowestVersion } from "@hypequery/protocol";
import {
  discoverSchema,
  measureProbeSql,
  type DiscoveredSchema,
} from "@hypequery/onboard-engine/introspection";
import { checkJoinCandidates } from "@hypequery/onboard-engine/join-candidates";
import { checkJoin } from "@hypequery/onboard-engine/join-check";
import type { ClickHouseQueryOptions } from "@/lib/clickhouse/test-connection";
import { applyTool, EMPTY_CONTRACT } from "./tools/tools";
import { staticGates } from "./checks/gates";
import { setupTables } from "./setup/setup";

/**
 * Decision 0018 end to end on a real server: the 2026-11-02 `hq_feedback`
 * re-test, where `responses.order_ref` couldn't reach `hq_retail.orders` on
 * the same server. Discovery lists both databases, the join is measured,
 * the draft passes its gates, every measure runs, and Core's planner joins
 * across the databases.
 */
const executorRequire = createRequire(
  new URL("../../../../executor/package.json", import.meta.url),
);
const { createQueryBuilder } = executorRequire("@hypequery/clickhouse") as {
  createQueryBuilder: (
    input: unknown,
  ) => Parameters<typeof createPortableSemanticExecutor>[0]["queryBuilder"];
};

const binary = process.env.CLICKHOUSE_LOCAL_BINARY;
const setup = `
CREATE DATABASE hq_feedback;
CREATE DATABASE hq_retail;
CREATE TABLE hq_retail.stores (store_code String, region LowCardinality(String)) ENGINE = MergeTree ORDER BY store_code;
INSERT INTO hq_retail.stores SELECT concat('S', toString(number)), if(number % 2 = 0, 'north', 'south') FROM numbers(20);
CREATE TABLE hq_retail.orders (order_ref String, store_code String, amount Decimal(18, 2), ordered_at DateTime('UTC')) ENGINE = MergeTree ORDER BY order_ref;
INSERT INTO hq_retail.orders SELECT concat('O', toString(number)), concat('S', toString(number % 20)), 10 + number % 7, toDateTime('2026-10-01 00:00:00', 'UTC') + number * 60 FROM numbers(2000);
CREATE TABLE hq_feedback.responses (response_id UInt64, order_ref String, score UInt8, submitted_at DateTime('UTC')) ENGINE = MergeTree ORDER BY response_id;
INSERT INTO hq_feedback.responses SELECT number, concat('O', toString(number % 2000)), number % 10, toDateTime('2026-10-02 00:00:00', 'UTC') + number * 60 FROM numbers(1500);
`;

let directory = "";
/** Runs as the connection would: `hq_feedback` is the request's default database. */
function execute(sql: string, params: Record<string, string> = {}) {
  return execFileSync(
    binary!,
    [
      "local",
      "--path",
      directory,
      "--database",
      "hq_feedback",
      ...Object.entries(params).map(([name, value]) => `--param_${name}=${value}`),
      "--multiquery",
      "--query",
      sql,
    ],
    { encoding: "utf8", timeout: 20_000 },
  );
}
const query = async (sql: string) => execute(sql);
const creds = {
  host: "http://clickhouse.local:8123",
  database: "hq_feedback",
  databases: ["hq_feedback", "hq_retail"],
  username: "reader",
  password: "",
};

describe.skipIf(!binary)("datasets across two databases on real ClickHouse", () => {
  let schema: DiscoveredSchema;
  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "hq-multi-db-"));
    execFileSync(binary!, ["local", "--path", directory, "--multiquery", "--query", setup], {
      encoding: "utf8",
      timeout: 20_000,
    });
    schema = await discoverSchema(creds, async (_creds, sql, options: ClickHouseQueryOptions) =>
      execute(sql, options.params),
    );
  });
  afterAll(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it("discovers both databases, keying the second's tables as db.table, and groups setup by database", () => {
    expect(schema.databases).toEqual(["hq_feedback", "hq_retail"]);
    expect(schema.tables.map((table) => [table.name, table.database, table.supported])).toEqual([
      ["responses", undefined, true],
      ["hq_retail.orders", "hq_retail", true],
      ["hq_retail.stores", "hq_retail", true],
    ]);
    // Column stats were sampled through the qualified table name.
    const orders = schema.tables.find((table) => table.name === "hq_retail.orders")!;
    expect(orders.rows).toBe(2000);
    expect(orders.sampledRows).toBe(2000);
    expect(orders.columns.find((column) => column.name === "store_code")?.stats?.distinct).toBe(20);
    expect(setupTables(schema).map((table) => [table.name, table.database])).toEqual([
      ["responses", "hq_feedback"],
      ["hq_retail.orders", "hq_retail"],
      ["hq_retail.stores", "hq_retail"],
    ]);
  });

  it("proposes and measures the cross-database join, then drafts, gates and runs it", async () => {
    const report = await checkJoinCandidates(
      schema,
      schema.tables.map((table) => table.name),
      query,
    );
    expect(
      report.candidates.find(
        (item) => item.child.table === "responses" && item.parent.table === "hq_retail.orders",
      ),
    ).toMatchObject({ outcome: "proposed", parentUniqueness: 1, containment: 1 });

    const check = await checkJoin(
      schema,
      {
        child: { table: "responses", column: "order_ref" },
        parent: { table: "hq_retail.orders", column: "order_ref" },
      },
      query,
    );
    expect(check).toMatchObject({
      status: "measured",
      unique: true,
      repeatedKeys: 0,
      containment: 1,
    });

    const copy = (name: string) => ({ label: name, description: `The ${name}.` });
    let contract = EMPTY_CONTRACT;
    for (const [name, input] of [
      [
        "upsert_dataset",
        {
          name: "orders",
          table: "hq_retail.orders",
          description: "Retail orders.",
          time_dimension: "ordered_at",
          dimensions: ["order_ref", "store_code", "ordered_at"].map((column) => ({
            name: column,
            column,
            ...copy(column),
            filterable: true,
            groupable: true,
          })),
          measures: [
            {
              name: "revenue",
              aggregation: "sum",
              column: "amount",
              ...copy("revenue"),
              synonyms: [],
            },
          ],
          filters: [],
        },
      ],
      [
        "upsert_dataset",
        {
          name: "responses",
          table: "responses",
          description: "Survey responses.",
          time_dimension: "submitted_at",
          dimensions: ["order_ref", "submitted_at"].map((column) => ({
            name: column,
            column,
            ...copy(column),
            filterable: true,
            groupable: true,
          })),
          measures: [
            {
              name: "average_score",
              aggregation: "avg",
              column: "score",
              ...copy("average score"),
              synonyms: [],
            },
          ],
          filters: [],
        },
      ],
      [
        "upsert_relationship",
        {
          dataset: "responses",
          name: "order",
          kind: "belongsTo",
          target: "orders",
          from: "order_ref",
          to: "order_ref",
          queryable: true,
        },
      ],
    ] as const) {
      const outcome = applyTool(name, input, contract, schema, {}, { joinChecks: [check] });
      expect(outcome.isError, outcome.content).toBe(false);
      contract = outcome.contract;
    }
    expect(contract.datasets.map((dataset) => [dataset.name, dataset.source])).toEqual([
      ["orders", "hq_retail.orders"],
      ["responses", "responses"],
    ]);
    for (const gate of staticGates(contract, schema)) expect(gate.issues).toEqual([]);

    // Gate 4's probe SQL, run as the executor would.
    for (const dataset of contract.datasets)
      for (const measure of dataset.measures)
        if (!("kind" in measure))
          expect(() => execute(measureProbeSql(dataset, measure))).not.toThrow();

    // Core's planner: responses (default database) joined to hq_retail.orders.
    const plane = createDeploymentSemanticDataPlane({
      // As publishing stores it: contract 2, since nothing here needs contract 3.
      deployment: validateProtocolDeploymentContractAtLowestVersion(contract),
      activationRevision: "a".repeat(64),
      authenticate: async () => ({ subject: "fixture-member", roles: [], scopes: [] }),
      execute: createPortableSemanticExecutor({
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
      }),
      limits: { maxRows: 100, deadlineMs: 10_000 },
    });
    const result = await plane.invoke({
      invocation: {
        kind: "hypequery-semantic-invocation",
        version: 1,
        target: { project: "fixture:feedback", environment: "production" },
        activationRevision: "a".repeat(64),
        operation: {
          kind: "dataset",
          dataset: "responses",
          measures: ["average_score"],
          dimensions: ["order.store_code"],
        },
      },
    });
    const rows = result.data as Record<string, unknown>[];
    expect(rows).toHaveLength(20);
    expect(rows.every((row) => /^S\d+$/.test(String(row["order.store_code"])))).toBe(true);

    // A dataset outside the default database: Core qualifies its columns as
    // hq_retail.orders.<column> (the three-part reference Core covers).
    const own = await plane.invoke({
      invocation: {
        kind: "hypequery-semantic-invocation",
        version: 1,
        target: { project: "fixture:feedback", environment: "production" },
        activationRevision: "a".repeat(64),
        operation: {
          kind: "dataset",
          dataset: "orders",
          measures: ["revenue"],
          dimensions: ["store_code"],
        },
      },
    });
    expect(own.data as unknown[]).toHaveLength(20);
  });
});
