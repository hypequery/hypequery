import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validateProtocolDeploymentContract } from "@hypequery/protocol";
import { groupingSql, parseGroups } from "./column-semantics-sql";
import type { DiscoveredTable } from "./introspection";

// Each order's latest version is EUR; an older, unmerged version said USD.
const table: DiscoveredTable = {
  name: "orders",
  supported: true,
  comment: "",
  engine: "ReplacingMergeTree",
  engineMetadata: {
    family: "ReplacingMergeTree",
    versionColumn: "version",
    deletedColumn: "deleted",
  },
  sortingKey: "id",
  columns: [
    { name: "id", type: "UInt64", supported: true, comment: "" },
    { name: "amount", type: "Decimal(20,2)", supported: true, comment: "" },
    { name: "currency", type: "LowCardinality(String)", supported: true, comment: "" },
    { name: "version", type: "UInt64", supported: true, comment: "" },
    { name: "deleted", type: "UInt8", supported: true, comment: "" },
    // MATERIALIZED: stored, but left out of SELECT *.
    { name: "currency_code", type: "String", supported: true, comment: "" },
  ],
};
const contract = validateProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      description: "Orders",
      tenant: { kind: "not-required" },
      rowResolution: { kind: "final", engine: "replacing", deletedColumn: "deleted" },
      dimensions: [],
      measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
      filters: [],
      relationships: [],
    },
  ],
});
const dataset = contract.datasets[0]!;
const measure = dataset.measures[0]! as Parameters<typeof groupingSql>[4] & object;
const scope = { kind: "bounded-rows" as const, maxRows: 10_000 };

describe("unit and status breakdowns of a current-rows dataset", () => {
  it("read the rows the measure reads: FINAL, without deleted rows", () => {
    const sql = groupingSql(table, table.columns[2]!, scope, dataset, measure);
    expect(sql).toContain("FROM `orders` FINAL WHERE 1 AND `deleted` = 0");
    // Named columns, never SELECT *, which drops ALIAS and MATERIALIZED columns.
    expect(sql).not.toContain("SELECT *");
  });

  it("keep raw rows for a dataset that serves every row", () => {
    const { rowResolution: _unused, ...plain } = dataset as typeof dataset & {
      rowResolution?: unknown;
    };
    const sql = groupingSql(table, table.columns[2]!, scope, plain as typeof dataset, measure);
    expect(sql).not.toContain("FINAL");
  });
});

const binary = process.env.CLICKHOUSE_LOCAL_BINARY;
let directory: string;
const query = (sql: string) =>
  execFileSync(binary!, ["local", "--path", directory, "--multiquery", "--query", sql], {
    encoding: "utf8",
    timeout: 10_000,
    stdio: ["pipe", "pipe", "pipe"],
  });

describe.skipIf(!binary)("current-rows breakdown on real ClickHouse", () => {
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "hq-current-rows-"));
    // Two inserts make two parts; with merges stopped, both versions stay on disk.
    query(
      "CREATE TABLE orders(id UInt64, amount Decimal(20,2), currency LowCardinality(String), version UInt64, deleted UInt8, currency_code String MATERIALIZED lower(currency)) ENGINE=ReplacingMergeTree(version, deleted) ORDER BY id; SYSTEM STOP MERGES orders; INSERT INTO orders VALUES (1, 10, 'USD', 1, 0), (2, 20, 'USD', 1, 0); INSERT INTO orders VALUES (1, 10, 'EUR', 2, 0), (2, 20, 'EUR', 2, 0);",
    );
  });
  afterAll(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it("sees only the current currency", () => {
    const parsed = parseGroups(
      query(groupingSql(table, table.columns[2]!, scope, dataset, measure)),
    );
    expect(parsed.groups.map((group) => group.value)).toEqual(["EUR"]);
    expect(parsed.sampledRows).toBe(2);
  });

  it("can break down a MATERIALIZED column", () => {
    const column = table.columns.find((item) => item.name === "currency_code")!;
    const parsed = parseGroups(query(groupingSql(table, column, scope, dataset, measure)));
    expect(parsed.groups.map((group) => group.value)).toEqual(["eur"]);
  });
});
