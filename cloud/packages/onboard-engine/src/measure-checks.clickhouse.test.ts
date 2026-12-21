import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema } from "./introspection";
import { sampleOf } from "./measure-check-sql";
import { runMeasureChecks } from "./measure-checks";

const binary = process.env.CLICKHOUSE_LOCAL_BINARY;
let directory: string;
let queue: Promise<unknown> = Promise.resolve();
function query(sql: string) {
  const result = queue.then(() =>
    execFileSync(
      binary!,
      [
        "local",
        "--max_threads",
        "2",
        "--background_schedule_pool_size",
        "2",
        "--path",
        directory,
        "--multiquery",
        "--query",
        sql,
      ],
      {
        encoding: "utf8",
        timeout: 20_000,
        maxBuffer: 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"],
      },
    ),
  );
  queue = result.catch(() => undefined);
  return result;
}
function contract(
  source = "orders",
  aggregation = "sum",
  join = false,
): ProtocolDeploymentContract {
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source,
        tenant: { kind: "not-required" },
        dimensions: [],
        filters: [],
        measures: [
          {
            name: "value",
            aggregation,
            field: aggregation === "countDistinct" ? "id" : "amount",
            filters: [],
          },
        ],
        relationships: join
          ? [
              {
                name: "customer",
                kind: "belongsTo",
                target: "customers",
                from: "customer_id",
                to: "id",
                queryable: true,
              },
            ]
          : [],
      },
      {
        name: "customers",
        source: "customers",
        tenant: { kind: "not-required" },
        dimensions: [],
        filters: [],
        measures: [],
        relationships: [],
      },
    ],
  } as unknown as ProtocolDeploymentContract;
}
const schema: DiscoveredSchema = {
  database: "default",
  truncated: false,
  tables: [
    ...["orders", "zeroes", "empty", "nullable"].map((name) => ({
      name,
      supported: true,
      comment: "",
      engine: "MergeTree",
      partitionKey: "period",
      columns: [],
    })),
    {
      name: "versions",
      supported: true,
      comment: "",
      engine: "ReplacingMergeTree",
      engineMetadata: {
        family: "ReplacingMergeTree",
        versionColumn: "version",
        deletedColumn: "deleted",
      },
      columns: [],
    },
    { name: "customers", supported: true, comment: "", engine: "MergeTree", columns: [] },
    {
      name: "readings",
      supported: true,
      comment: "",
      engine: "MergeTree",
      columns: [{ name: "amount", type: "Float64", comment: "", supported: true }],
    },
    { name: "events", supported: true, comment: "", engine: "MergeTree", columns: [] },
    {
      name: "big",
      supported: true,
      comment: "",
      engine: "MergeTree",
      partitionKey: "period",
      sortingKey: "id",
      columns: [{ name: "id", type: "UInt64", comment: "", supported: true }],
    },
    {
      name: "current",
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
        { name: "id", type: "UInt64", comment: "", supported: true },
        { name: "tenant_id", type: "String", comment: "", supported: true },
        { name: "amount", type: "Decimal(20, 2)", comment: "", supported: true },
      ],
    },
    ...["tenanted", "orphaned"].map((name) => ({
      name,
      supported: true,
      comment: "",
      engine: "MergeTree",
      sortingKey: "tenant_id, id",
      columns: [
        { name: "tenant_id", type: "String", comment: "", supported: true },
        { name: "id", type: "UInt64", comment: "", supported: true },
        { name: "amount", type: "Decimal(20, 2)", comment: "", supported: true },
      ],
    })),
    {
      name: "tiny",
      supported: true,
      comment: "",
      engine: "MergeTree",
      sortingKey: "id",
      columns: [
        { name: "id", type: "UInt64", comment: "", supported: true },
        { name: "amount", type: "Decimal(20, 2)", comment: "", supported: true },
      ],
    },
    {
      name: "bigversions",
      supported: true,
      comment: "",
      engine: "ReplacingMergeTree",
      engineMetadata: {
        family: "ReplacingMergeTree",
        versionColumn: "version",
        deletedColumn: "deleted",
      },
      sortingKey: "id",
      columns: [{ name: "id", type: "UInt64", comment: "", supported: true }],
    },
  ],
};

describe.runIf(Boolean(binary))("verification SQL on real ClickHouse", () => {
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "hq-n12-live-"));
    await query(`
      SET optimize_on_insert = 0;
      CREATE TABLE orders(id UInt64, period UInt8, amount Decimal(20,2), customer_id UInt64) ENGINE=MergeTree PARTITION BY period ORDER BY id;
      INSERT INTO orders VALUES (1,1,10,1),(2,2,20,1),(2,2,20,2);
      CREATE TABLE customers(id UInt64) ENGINE=MergeTree ORDER BY id;
      INSERT INTO customers VALUES (1),(1),(2);
      CREATE TABLE zeroes AS orders;
      INSERT INTO zeroes VALUES (1,1,0,1),(2,2,0,1),(2,2,0,2);
      CREATE TABLE empty AS orders;
      CREATE TABLE nullable(id Nullable(UInt64),period UInt8,amount Decimal(20,2),customer_id UInt64) ENGINE=MergeTree PARTITION BY period ORDER BY period;
      INSERT INTO nullable VALUES (NULL,1,0,1),(1,1,0,1),(1,2,0,1),(2,2,0,2);
      CREATE TABLE versions(id UInt64,amount Decimal(20,2),version UInt64,deleted UInt8) ENGINE=ReplacingMergeTree(version,deleted) ORDER BY id;
      INSERT INTO versions VALUES (1,10,1,0),(1,20,2,0),(2,5,1,0),(2,0,2,1);
      CREATE TABLE readings(id UInt64, amount Float64) ENGINE=MergeTree ORDER BY id;
      INSERT INTO readings SELECT number, number * 0.1 + 0.01 FROM numbers(50000);
      CREATE TABLE events(id UInt64, amount DateTime) ENGINE=MergeTree ORDER BY id;
      INSERT INTO events VALUES (1,'2026-10-01 10:00:00'),(2,'2026-09-30 09:00:00'),(3,'2026-10-02 11:00:00');
      CREATE TABLE big(id UInt64, period UInt8, amount Decimal(20,2), customer_id UInt64) ENGINE=MergeTree PARTITION BY period ORDER BY id;
      INSERT INTO big SELECT number, number % 3, number % 100, number % 7 FROM numbers(1200000);
      CREATE TABLE bigversions(id UInt64, amount Decimal(20,2), version UInt64, deleted UInt8) ENGINE=ReplacingMergeTree(version, deleted) ORDER BY id SETTINGS max_bytes_to_merge_at_max_space_in_pool = 1, max_bytes_to_merge_at_min_space_in_pool = 1;
      INSERT INTO bigversions SELECT number, 1, 1, 0 FROM numbers(20000);
      INSERT INTO bigversions SELECT number, 2, 2, 0 FROM numbers(500);
      INSERT INTO bigversions SELECT number, 0, 3, 1 FROM numbers(50);
      CREATE TABLE tenanted(tenant_id String, id UInt64, amount Decimal(20,2)) ENGINE=MergeTree ORDER BY (tenant_id, id);
      INSERT INTO tenanted VALUES ('acme',1,10),('acme',2,20),('acme',3,30),('acme',4,40),('beta',1,5);
      CREATE TABLE current(id UInt64, tenant_id String, amount Decimal(20,2), version UInt64, deleted UInt8) ENGINE=ReplacingMergeTree(version, deleted) ORDER BY id;
      SYSTEM STOP MERGES current;
      INSERT INTO current VALUES (1,'a',10,1,0),(2,'a',20,1,0),(3,'a',5,1,0),(4,'a',3,1,0);
      INSERT INTO current VALUES (1,'a',100,2,1),(2,'a',30,2,0),(3,'a',7,2,0),(4,'b',8,2,0);
      CREATE TABLE orphaned AS tenanted;
      INSERT INTO orphaned VALUES ('acme',1,10),('acme',2,20),('',3,7);
      CREATE TABLE tiny(id UInt64, amount Decimal(20,2)) ENGINE=MergeTree ORDER BY id;
      INSERT INTO tiny VALUES (1,1),(2,2),(3,3),(4,4),(5,5);
    `);
  }, 60_000);
  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });
  it("reconciles sums across partitions and distinct counts independently", async () => {
    const sum = await runMeasureChecks(schema, contract(), query);
    expect(sum.map((c) => [c.check, c.outcome])).toEqual([
      ["M1", "passed"],
      ["M2", "passed"],
    ]);
    expect(sum[1]?.proof?.result.primary_value).toBe("50");
    const distinct = await runMeasureChecks(schema, contract("nullable", "countDistinct"), query);
    expect(distinct[1]).toMatchObject({
      outcome: "passed",
      proof: { result: { primary_value: "2", secondary_value: "2" } },
    });
  }, 60_000);
  it("measures raw/FINAL differences including soft deletes", async () => {
    const checks = await runMeasureChecks(schema, contract("versions"), query);
    expect(checks[0]).toMatchObject({
      outcome: "failed",
      difference: "-15",
      proof: {
        result: {
          primary_value: "35",
          secondary_value: "20",
          primary_rows: "4",
          secondary_rows: "1",
        },
      },
    });
    // Hash-bucket subtotals give unpartitioned sums an independent route.
    expect(checks[1]?.outcome).toBe("passed");
  }, 60_000);
  it("detects fan-out when sums increase and when zero sums conceal multiplication", async () => {
    const normal = await runMeasureChecks(schema, contract("orders", "sum", true), query);
    expect(normal[2]).toMatchObject({ outcome: "failed", difference: "30", rowDifference: "2" });
    const zero = await runMeasureChecks(schema, contract("zeroes", "sum", true), query);
    expect(zero[2]).toMatchObject({ outcome: "failed", difference: "0", rowDifference: "2" });
  }, 60_000);
  it("verifies count, avg, min and max on unpartitioned decimal, float and date columns", async () => {
    for (const source of ["orders", "readings"])
      for (const aggregation of ["count", "avg", "min", "max"]) {
        const checks = await runMeasureChecks(schema, contract(source, aggregation), query);
        expect([source, aggregation, checks.map((c) => c.outcome)]).toEqual([
          source,
          aggregation,
          ["passed", "passed"],
        ]);
      }
    for (const aggregation of ["min", "max"]) {
      const checks = await runMeasureChecks(schema, contract("events", aggregation), query);
      expect(checks.map((c) => c.outcome)).toEqual(["passed", "passed"]);
    }
    const earliest = await runMeasureChecks(schema, contract("events", "min"), query);
    expect(earliest[1]?.proof?.result.secondary_value).toBe("2026-09-30 09:00:00");
  }, 60_000);
  it("lets old versions and join repeats pass only measures they cannot change", async () => {
    const max = await runMeasureChecks(schema, contract("versions", "max"), query);
    expect(max[0]).toMatchObject({ outcome: "passed", rowDifference: "-3" });
    const count = await runMeasureChecks(schema, contract("versions", "count"), query);
    expect(count[0]?.outcome).toBe("failed");
    const joinedMax = await runMeasureChecks(schema, contract("orders", "max", true), query);
    expect(joinedMax[2]).toMatchObject({ check: "J1", outcome: "passed", rowDifference: "2" });
    const joinedCount = await runMeasureChecks(schema, contract("orders", "count", true), query);
    expect(joinedCount[2]).toMatchObject({ check: "J1", outcome: "failed" });
  }, 60_000);
  it("verifies a large table on a sort-key sample within a small read cap", async () => {
    // 1.2 million rows read by two routes would exceed this cap many times over; the
    // indexed sample reads a few granules per part (about 120,000 rows in total).
    const capped = (sql: string) =>
      query(
        sql.replace(
          " FORMAT JSONEachRow",
          " SETTINGS max_rows_to_read=300000, read_overflow_mode='throw' FORMAT JSONEachRow",
        ),
      );
    for (const aggregation of ["sum", "count", "avg", "min", "max", "countDistinct"]) {
      const checks = await runMeasureChecks(schema, contract("big", aggregation), capped);
      expect([aggregation, checks.map((c) => [c.outcome, c.scope?.kind])]).toEqual([
        aggregation,
        [
          ["passed", "sample"],
          ["passed", "sample"],
        ],
      ]);
    }
    // Ids 0–9,999: the first 10,000 rows in sort-key order, across all partitions.
    const sum = await runMeasureChecks(schema, contract("big"), capped);
    expect(sum[1]?.proof?.result).toMatchObject({ primary_value: "495000", parts: 8 });
    // Joins read only parent rows the sampled children can match.
    const joined = await runMeasureChecks(schema, contract("big", "sum", true), capped);
    expect(joined[2]).toMatchObject({ check: "J1", outcome: "failed", scope: { kind: "sample" } });
  }, 60_000);
  it("checks a sort-keyed table smaller than the sample whole", async () => {
    // Five rows have no 10,000th: the boundary subquery still returns a (default) row, which
    // ClickHouse 25 requires of a Tuple scalar, and hq_all reads every row.
    const table = schema.tables.find((item) => item.name === "tiny")!;
    const boundary = await query(
      `${sampleOf(table)!.with} SELECT isNull(hq_b) AS missing, hq_all AS whole FORMAT JSONEachRow`,
    );
    expect(JSON.parse(boundary)).toEqual({ missing: 0, whole: 1 });
    for (const aggregation of ["sum", "count", "avg", "min", "max", "countDistinct"]) {
      const checks = await runMeasureChecks(schema, contract("tiny", aggregation), query);
      expect([aggregation, checks.map((c) => [c.check, c.outcome, c.scope])]).toEqual([
        aggregation,
        [
          ["M1", "passed", undefined],
          ["M2", "passed", undefined],
        ],
      ]);
    }
    const sum = await runMeasureChecks(schema, contract("tiny"), query);
    expect(sum[0]?.proof?.result).toMatchObject({ primary_value: "15", complete: 1 });
  }, 60_000);
  it("samples whole keys, so raw rows and current records cover the same records", async () => {
    // 10,000 rows in key order end at id 9,449; every version of those ids is included.
    const checks = await runMeasureChecks(schema, contract("bigversions"), query);
    expect(checks[0]).toMatchObject({
      outcome: "failed",
      scope: { kind: "sample" },
      difference: "-600",
      proof: { result: { primary_value: "10450", secondary_value: "9850" } },
    });
    const max = await runMeasureChecks(schema, contract("bigversions", "max"), query);
    expect(max[0]?.outcome).toBe("passed");
  }, 60_000);
  it("lets members confirm a check whose sample still exceeds the cap", async () => {
    const tiny = (sql: string) =>
      query(
        sql.replace(
          " FORMAT JSONEachRow",
          " SETTINGS max_rows_to_read=10, read_overflow_mode='throw' FORMAT JSONEachRow",
        ),
      );
    const checks = await runMeasureChecks(schema, contract("big"), tiny);
    expect(checks.every((c) => c.outcome === "skipped" && c.coverage === "too-large")).toBe(true);
  }, 60_000);
  it("checks a tenant-scoped measure inside the busiest tenant and its rows per tenant", async () => {
    const scoped = (source: string) =>
      ({
        kind: "hypequery-deployment",
        version: 2,
        datasets: [
          {
            ...contract(source).datasets[0]!,
            tenant: { kind: "required", field: "tenant_id" },
          },
        ],
      }) as unknown as ProtocolDeploymentContract;
    const checks = await runMeasureChecks(schema, scoped("tenanted"), query);
    expect(checks.map((c) => [c.check, c.outcome, c.withinTenant])).toEqual([
      ["M1", "passed", true],
      ["M2", "passed", true],
      ["S1", "passed", undefined],
    ]);
    // Only acme's rows, filtered as an API request for acme would be.
    expect(checks[0]?.proof?.result.primary_value).toBe("100");
    expect(checks[0]?.proof?.sql).toContain("`tenant_id` = CAST('acme', 'String')");
    expect(checks[0]?.reason).toMatch(/^Within one sampled tenant: /);
    const orphaned = await runMeasureChecks(schema, scoped("orphaned"), query);
    expect(orphaned.find((c) => c.check === "S1")).toMatchObject({
      outcome: "failed",
      reason: "1 row this measure counts has no tenant value, so no tenant's numbers include them.",
    });
  }, 60_000);
  it("checks a dataset read as current rows against an independent latest-version rebuild", async () => {
    const resolved = (tenant: boolean) =>
      ({
        kind: "hypequery-deployment",
        version: 2,
        datasets: [
          {
            ...contract("current").datasets[0]!,
            rowResolution: { kind: "final", engine: "replacing", deletedColumn: "deleted" },
            ...(tenant ? { tenant: { kind: "required", field: "tenant_id" } } : {}),
          },
        ],
      }) as unknown as ProtocolDeploymentContract;
    const checks = await runMeasureChecks(schema, resolved(false), query);
    // Current rows: 2 → 30, 3 → 7, 4 → 8; key 1's latest version is deleted.
    expect(checks.find((c) => c.check === "M1")).toMatchObject({
      outcome: "passed",
      proof: { result: { primary_value: "45", secondary_value: "45" } },
    });
    expect(checks.find((c) => c.check === "M2")?.outcome).toBe("passed");
    // Inside tenant a, key 4 (moved to b) and the deleted key 1 are not counted.
    const scoped = await runMeasureChecks(schema, resolved(true), query);
    expect(scoped.find((c) => c.check === "M1")).toMatchObject({
      outcome: "passed",
      withinTenant: true,
      proof: { result: { primary_value: "37", secondary_value: "37" } },
    });
  }, 60_000);
  it("reports an empty average as unverifiable data, not a refused query", async () => {
    const checks = await runMeasureChecks(schema, contract("empty", "avg"), query);
    expect(checks.every((c) => c.outcome === "skipped" && c.coverage === "no-verifier")).toBe(true);
  }, 60_000);
  it("does not verify empty data or physical-read overflow", async () => {
    expect(
      (await runMeasureChecks(schema, contract("empty"), query)).every(
        (c) => c.outcome === "skipped",
      ),
    ).toBe(true);
    const bounded = (sql: string) =>
      query(
        sql.replace(
          " FORMAT JSONEachRow",
          " SETTINGS max_rows_to_read=1, read_overflow_mode='throw' FORMAT JSONEachRow",
        ),
      );
    const checks = await runMeasureChecks(schema, contract(), bounded);
    expect(checks.every((c) => c.outcome === "skipped")).toBe(true);
  }, 60_000);
});
