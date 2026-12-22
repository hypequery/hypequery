import { describe, expect, it, vi } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema } from "./introspection";
import { ClickHouseConnectionError } from "./clickhouse-query";
import {
  measureCheckFingerprint,
  reusableMeasureChecks,
  runMeasureChecks,
  MEASURE_CHECK_LIMITS,
  type VerificationQuery,
} from "./measure-checks";

export const schema: DiscoveredSchema = {
  database: "test",
  truncated: false,
  tables: [
    {
      name: "orders",
      supported: true,
      comment: "",
      engine: "MergeTree",
      partitionKey: "period",
      columns: [{ name: "amount", type: "Decimal(20,2)", supported: true, comment: "" }],
    },
    { name: "customers", supported: true, comment: "", engine: "MergeTree", columns: [] },
  ],
};
export function model(aggregation = "sum", relationship = true): ProtocolDeploymentContract {
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: "orders",
        tenant: { kind: "not-required" },
        dimensions: [],
        filters: [],
        measures: [{ name: "revenue", aggregation, field: "amount", filters: [] }],
        relationships: relationship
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
const row = (overrides: object = {}) =>
  JSON.stringify({
    primary_value: "30.00",
    secondary_value: "30.00",
    primary_rows: "3",
    secondary_rows: "3",
    populated: "3",
    parts: 2,
    ...overrides,
  });

describe("measure verification", () => {
  it("runs genuinely different partition and grouping routes, with complete SQL proof", async () => {
    const query = vi.fn<VerificationQuery>(async () => row());
    const checks = await runMeasureChecks(schema, model(), query, () => 0);
    expect(checks.map((c) => [c.check, c.outcome])).toEqual([
      ["M1", "passed"],
      ["M2", "passed"],
      ["J1", "passed"],
    ]);
    expect(query.mock.calls[1]?.[0]).toContain("GROUP BY hq_bucket");
    expect(query.mock.calls[2]?.[0]).toContain("ALL LEFT JOIN");
    expect(query.mock.calls.every(([sql]) => !sql.includes("LIMIT"))).toBe(true);
    expect(checks[0]?.proof?.at).toBe("1970-01-01T00:00:00.000Z");
    const distinct = vi.fn<VerificationQuery>(async () => row());
    await runMeasureChecks(schema, model("countDistinct", false), distinct);
    expect(distinct.mock.calls[1]?.[0]).toContain("COUNT(DISTINCT `amount`)");
    expect(distinct.mock.calls[1]?.[0]).toContain("SELECT DISTINCT `amount`");
  });
  it("names a window or shift measure's missing verifier as such, not as a formula", async () => {
    const base = model("sum", false);
    const [orders, ...rest] = base.datasets as unknown as Record<string, unknown>[];
    const timed = {
      ...base,
      datasets: [
        {
          ...orders,
          measures: [
            ...(orders!.measures as unknown[]),
            {
              kind: "window",
              name: "revenue7d",
              measure: "revenue",
              trailing: { amount: 7, unit: "day" },
            },
            {
              kind: "shift",
              name: "revenueLastYear",
              measure: "revenue",
              interval: { amount: 1, unit: "year" },
            },
          ],
        },
        ...rest,
      ],
    } as unknown as ProtocolDeploymentContract;
    const checks = await runMeasureChecks(
      schema,
      timed,
      vi.fn<VerificationQuery>(async () => row()),
    );
    const reason = (measure: string) =>
      checks.find((check) => check.measure === measure && check.check === "M1")?.reason;
    expect(reason("revenue7d")).toMatch(/^Window measures need/);
    expect(reason("revenueLastYear")).toMatch(/^Shift measures need/);
  });
  it("reconciles the actual raw contract rather than mixing resolved and raw semantics", async () => {
    const versioned = {
      ...schema,
      tables: schema.tables.map((table) =>
        table.name === "orders"
          ? {
              ...table,
              engine: "ReplacingMergeTree",
              engineMetadata: { family: "ReplacingMergeTree", versionColumn: "version" },
            }
          : table,
      ),
    };
    const query = vi.fn<VerificationQuery>(async () => row());
    await runMeasureChecks(versioned, model("countDistinct", false), query);
    expect(query.mock.calls[0]?.[0]).toContain("FINAL");
    expect(query.mock.calls[1]?.[0]).not.toContain("FINAL");
  });
  it("reports decimal differences without rounding large integers or zero-baseline percentages", async () => {
    const checks = await runMeasureChecks(schema, model("countDistinct", false), async () =>
      row({ primary_value: "9007199254740993000.00", secondary_value: "9007199254740993000.01" }),
    );
    expect(checks[0]).toMatchObject({ outcome: "failed", difference: "0.01" });
    const zero = await runMeasureChecks(schema, model("countDistinct", false), async () =>
      row({ primary_value: "0", secondary_value: "5" }),
    );
    expect(zero[0]).toMatchObject({ outcome: "failed", difference: "5", impactPercent: null });
  });
  it("allows only floating-point rounding on float sums, never on exact types", async () => {
    const floats = {
      ...schema,
      tables: schema.tables.map((table) =>
        table.name === "orders"
          ? {
              ...table,
              columns: [
                { name: "amount", type: "Nullable(Float64)", supported: true, comment: "" },
              ],
            }
          : table,
      ),
    };
    const rounding = row({
      primary_value: "1234567.8900000001",
      secondary_value: "1234567.8899999999",
    });
    const checks = await runMeasureChecks(floats, model("sum", false), async () => rounding);
    expect(checks.map((c) => [c.check, c.outcome])).toEqual([
      ["M1", "passed"],
      ["M2", "passed"],
    ]);
    expect(checks[0]?.reason).toContain("floating-point rounding");
    const real = await runMeasureChecks(floats, model("sum", false), async () =>
      row({ primary_value: "1234567.89", secondary_value: "1234568.89" }),
    );
    expect(real.map((c) => c.outcome)).toEqual(["failed", "failed"]);
    const exact = await runMeasureChecks(schema, model("sum", false), async () => rounding);
    expect(exact.map((c) => c.outcome)).toEqual(["failed", "failed"]);
  });
  it("checks count, avg, min and max against a separately formulated route", async () => {
    for (const [aggregation, shape] of [
      ["count", /FROM \(SELECT `amount` FROM .* WHERE isNotNull\(`amount`\)\)/],
      ["avg", /toFloat64\(sum\(`amount`\)\) \/ count\(`amount`\)/],
      ["min", /ORDER BY `amount` ASC LIMIT 1/],
      ["max", /ORDER BY `amount` DESC LIMIT 1/],
    ] as const) {
      const query = vi.fn<VerificationQuery>(async () => row());
      const checks = await runMeasureChecks(schema, model(aggregation, false), query);
      expect(checks.map((c) => [c.check, c.outcome])).toEqual([
        ["M1", "passed"],
        ["M2", "passed"],
      ]);
      expect(query.mock.calls[1]?.[0]).toMatch(shape);
    }
    const changed = await runMeasureChecks(schema, model("max", false), async () =>
      row({ secondary_value: "29.99" }),
    );
    expect(changed.find((c) => c.check === "M2")?.outcome).toBe("failed");
  });
  it("counts distinct ids for a count of the table's own id, so repeated ids fail M2", async () => {
    const events: DiscoveredSchema = {
      ...schema,
      tables: [
        {
          ...schema.tables[0]!,
          columns: [{ name: "order_id", type: "String", supported: true, comment: "" }],
        },
        schema.tables[1]!,
      ],
    };
    const counted = model("count", false);
    const measure = counted.datasets[0]!.measures[0]! as { field: string };
    measure.field = "order_id";
    // Four rows, three distinct ids: one order was delivered twice.
    const query = vi.fn<VerificationQuery>(async (sql) =>
      row(
        sql.includes("uniqExact(`order_id`)")
          ? { primary_value: "4", secondary_value: "3" }
          : { primary_value: "4", secondary_value: "4" },
      ),
    );
    const checks = await runMeasureChecks(events, counted, query);
    expect(query.mock.calls[1]?.[0]).toContain(
      "SELECT toString(uniqExact(`order_id`)) AS value, toString(count()) AS rows FROM `orders` WHERE isNotNull(`order_id`)",
    );
    expect(checks.find((c) => c.check === "M2")).toMatchObject({
      outcome: "failed",
      reason:
        "Some order_id values repeat, so this count includes repeated rows such as retried events; count distinct order_id instead.",
    });
  });
  it("compares date extremes as text and averages within division rounding", async () => {
    const dates = await runMeasureChecks(schema, model("min", false), async () =>
      row({ primary_value: "2026-09-30 09:00:00", secondary_value: "2026-09-30 09:00:00" }),
    );
    expect(dates.map((c) => c.outcome)).toEqual(["passed", "passed"]);
    const later = await runMeasureChecks(schema, model("min", false), async () =>
      row({ primary_value: "2026-09-30 09:00:00", secondary_value: "2026-10-01 09:00:00" }),
    );
    expect(later.map((c) => c.outcome)).toEqual(["failed", "failed"]);
    const average = await runMeasureChecks(schema, model("avg", false), async () =>
      row({ primary_value: "6.583333333333333", secondary_value: "6.583333333333334" }),
    );
    expect(average.find((c) => c.check === "M2")?.outcome).toBe("passed");
  });
  it("treats repeated rows as harmless only for min, max and countDistinct", async () => {
    const fanOut = row({ secondary_rows: "6" });
    for (const aggregation of ["min", "max", "countDistinct"])
      expect(
        (await runMeasureChecks(schema, model(aggregation), async () => fanOut)).find(
          (c) => c.check === "J1",
        ),
      ).toMatchObject({
        outcome: "passed",
        reason: "The values agree; repeated rows cannot change this measure.",
      });
    for (const aggregation of ["sum", "count", "avg"])
      expect(
        (await runMeasureChecks(schema, model(aggregation), async () => fanOut)).find(
          (c) => c.check === "J1",
        )?.outcome,
      ).toBe("failed");
  });
  it("reads the same sort-key sample in both routes and records it when the table is larger", async () => {
    const keyed = {
      ...schema,
      tables: schema.tables.map((table) =>
        table.name === "orders"
          ? {
              ...table,
              sortingKey: "tenant, created_at",
              columns: [
                ...table.columns,
                { name: "tenant", type: "UInt32", supported: true, comment: "" },
                { name: "created_at", type: "DateTime", supported: true, comment: "" },
              ],
            }
          : table,
      ),
    };
    const query = vi.fn<VerificationQuery>(async () => row({ complete: 0 }));
    const checks = await runMeasureChecks(keyed, model("sum", false), query);
    expect(checks.map((c) => [c.check, c.outcome, c.scope])).toEqual([
      ["M1", "passed", { kind: "sample", rows: MEASURE_CHECK_LIMITS.sampleRows }],
      ["M2", "passed", { kind: "sample", rows: MEASURE_CHECK_LIMITS.sampleRows }],
    ]);
    const sql = query.mock.calls[1]![0];
    expect(sql).toMatch(
      // The boundary query also says whether there was a 10,000th row: no separate count.
      /^WITH \(SELECT tuple\(any\(hq_k\), count\(\)\) FROM \(SELECT tuple\(`tenant`, `created_at`\) AS hq_k FROM `orders` ORDER BY `tenant`, `created_at` LIMIT 1 OFFSET 9999\)\) AS hq_s, hq_s\.1 AS hq_b, hq_s\.2 = 0 AS hq_all/,
    );
    // Lexicographic bound on both key columns, applied to each route.
    const bound =
      "(hq_all OR (`tenant` < hq_b.1) OR (`tenant` = hq_b.1 AND `created_at` <= hq_b.2))";
    expect(sql.split(bound).length - 1).toBe(2);
    expect(checks[1]?.reason).toContain("same sample");
    // A table no larger than the sample is checked whole and keeps no scope.
    const whole = await runMeasureChecks(keyed, model("sum", false), async () =>
      row({ complete: 1 }),
    );
    expect(whole.map((c) => c.scope)).toEqual([undefined, undefined]);
  });
  it("lets members confirm a tenant-scoped measure with no tenant to check within, but reruns a refused pick", async () => {
    const scoped = {
      ...model("sum", false),
      datasets: [
        {
          ...model("sum", false).datasets[0]!,
          tenant: { kind: "required", field: "tenant_id" },
        },
      ],
    } as ProtocolDeploymentContract;
    const tenantSchema = {
      ...schema,
      tables: [
        {
          ...schema.tables[0]!,
          columns: [
            ...schema.tables[0]!.columns,
            { name: "tenant_id", type: "String", supported: true, comment: "" },
          ],
        },
      ],
    };
    const none = await runMeasureChecks(tenantSchema, scoped, async () => "");
    expect(none.map((c) => [c.check, c.outcome, c.coverage])).toEqual([
      ["M1", "skipped", "no-verifier"],
      ["M2", "skipped", "no-verifier"],
      ["S1", "skipped", "no-verifier"],
    ]);
    const refused = await runMeasureChecks(tenantSchema, scoped, async () => {
      throw new Error("refused");
    });
    expect(refused.every((c) => c.outcome === "skipped" && c.coverage === undefined)).toBe(true);
    expect(refused[0]?.reason).toBe(
      "No tenant could be picked to check within: the query could not run. This cell is unverified.",
    );
    // Says what stopped it, without ClickHouse's message.
    const slow = await runMeasureChecks(tenantSchema, scoped, async () => {
      throw Object.assign(new Error("secret row value"), { exceptionCode: 159 });
    });
    expect(slow[0]?.reason).toMatch(/: it ran out of time or memory\./);
    expect(JSON.stringify(slow)).not.toContain("secret");
  });
  it("checks a join between tenant-scoped datasets inside the same tenant on both sides", async () => {
    const tenantKey = { name: "tenant_id", type: "String", supported: true, comment: "" };
    const tenantSchema = {
      ...schema,
      tables: schema.tables.map((table) => ({ ...table, columns: [...table.columns, tenantKey] })),
    };
    const required = { kind: "required", field: "tenant_id" };
    const both = {
      ...model(),
      datasets: model().datasets.map((dataset) => ({ ...dataset, tenant: required })),
    } as ProtocolDeploymentContract;
    const query = vi.fn<VerificationQuery>(async (sql) =>
      sql.includes("AS tenant FROM") ? JSON.stringify({ tenant: "acme" }) : row(),
    );
    const checks = await runMeasureChecks(tenantSchema, both, query, () => 0);
    const j1 = checks.find((c) => c.check === "J1");
    expect(j1?.outcome).toBe("passed");
    // The join target is filtered to the base's sampled tenant, as the executor's row scope does.
    expect(j1?.proof?.sql).toContain(
      "FROM (SELECT * FROM `customers` WHERE `tenant_id` = CAST('acme', 'String'))",
    );
    // A tenant-scoped target joined from a dataset with no tenant still has no verifier.
    const targetOnly = {
      ...model(),
      datasets: model().datasets.map((dataset, i) =>
        i === 1 ? { ...dataset, tenant: required } : dataset,
      ),
    } as ProtocolDeploymentContract;
    const unscoped = await runMeasureChecks(tenantSchema, targetOnly, query, () => 0);
    expect(unscoped.find((c) => c.check === "J1")).toMatchObject({
      outcome: "skipped",
      coverage: "no-verifier",
      reason: "Tenant-scoped joins need a tenant-specific verifier.",
    });
  });
  it("lets members confirm what is too large to check, but not other failures", async () => {
    const limit = Object.assign(new Error("ClickHouse returned HTTP 500."), { exceptionCode: 159 });
    const unpartitioned = {
      ...schema,
      tables: schema.tables.map((table) => ({ ...table, partitionKey: undefined })),
    };
    const large = await runMeasureChecks(unpartitioned, model("sum", false), async () => {
      throw limit;
    });
    expect(large.every((c) => c.outcome === "skipped" && c.coverage === "too-large")).toBe(true);
    const broken = await runMeasureChecks(unpartitioned, model("sum", false), async () => {
      throw Object.assign(new Error("ClickHouse returned HTTP 500."), { exceptionCode: 47 });
    });
    expect(broken.every((c) => c.outcome === "skipped" && !c.coverage)).toBe(true);
  });
  const threeMeasures = () => {
    const base = model("sum", false);
    const three = {
      ...base,
      datasets: base.datasets.map((dataset, i) =>
        i === 0
          ? {
              ...dataset,
              measures: ["revenue", "tax", "refunds"].map((name) => ({
                ...dataset.measures[0]!,
                name,
              })),
            }
          : dataset,
      ),
    } as typeof base;
    return three;
  };
  it("asks once per check shape when a table has too many rows, so the budget isn't spent on repeats", async () => {
    const limit = Object.assign(new Error("ClickHouse returned HTTP 500."), { exceptionCode: 158 });
    const query = vi.fn(async () => {
      throw limit;
    });
    const checks = await runMeasureChecks(schema, threeMeasures(), query);
    // About one M1 and one M2 query for the table (checks run in parallel, so one more may
    // start before the first answer); the other measures reuse it.
    expect(query.mock.calls.length).toBeLessThanOrEqual(2 + MEASURE_CHECK_LIMITS.concurrency);
    expect(query.mock.calls.length).toBeLessThan(6);
    expect(checks).toHaveLength(6);
    expect(checks.every((c) => c.coverage === "too-large")).toBe(true);
  });
  it("still runs each measure when one hits a memory limit, which depends on the measure", async () => {
    const limit = Object.assign(new Error("ClickHouse returned HTTP 500."), { exceptionCode: 241 });
    const query = vi.fn(async () => {
      throw limit;
    });
    await runMeasureChecks(schema, threeMeasures(), query);
    expect(query).toHaveBeenCalledTimes(6);
  });
  it("fails fan-out even when multiplied zero values leave the total unchanged", async () => {
    const checks = await runMeasureChecks(schema, model(), async () =>
      row({ primary_value: "0", secondary_value: "0", secondary_rows: "6" }),
    );
    expect(checks.find((c) => c.check === "J1")).toMatchObject({
      outcome: "failed",
      difference: "0",
      rowDifference: "3",
      rowImpactPercent: 100,
    });
  });
  it("keeps empty, all-null, nonfinite, incomplete and refused results unverified", async () => {
    for (const value of [
      row({ primary_rows: "0", populated: "0" }),
      row({ populated: "0" }),
      row({ primary_value: "nan" }),
      row() + "\n" + row(),
      "not json",
    ]) {
      const checks = await runMeasureChecks(
        schema,
        model("countDistinct", false),
        async () => value,
      );
      expect(checks.every((c) => c.outcome === "skipped")).toBe(true);
    }
    const checks = await runMeasureChecks(schema, model(), async () => {
      throw new Error("secret database response");
    });
    expect(JSON.stringify(checks)).not.toContain("secret");
    expect(checks.every((c) => c.outcome === "skipped")).toBe(true);
  });
  it("leaves a sample with no values as nothing to verify, which the member may confirm", async () => {
    // A sparse column (revenue only on purchase events): both routes come back NULL.
    const checks = await runMeasureChecks(schema, model(), async () =>
      JSON.stringify({
        primary_value: null,
        secondary_value: null,
        primary_rows: "10000",
        secondary_rows: "10000",
        populated: "0",
        complete: 0,
      }),
    );
    const sums = checks.filter((c) => c.check === "M1" || c.check === "M2");
    expect(sums.length).toBeGreaterThan(0);
    for (const check of sums)
      expect(check).toMatchObject({
        outcome: "skipped",
        coverage: "no-verifier",
        reason: expect.stringContaining("nothing to cross-check"),
      });
  });
  it("says when ClickHouse couldn't be reached, which only needs a retry", async () => {
    const checks = await runMeasureChecks(schema, model(), async () => {
      throw new ClickHouseConnectionError("Connection reset by peer");
    });
    expect(checks.every((c) => c.reason?.includes("could not be reached"))).toBe(true);
    const slow = await runMeasureChecks(schema, model(), async () => {
      throw new ClickHouseConnectionError("ClickHouse query exceeded its time budget.");
    });
    expect(slow.some((c) => c.reason?.includes("could not be reached"))).toBe(false);
  });
  it("does not count a single data part or tenant-global totals as independent proof, but sums unpartitioned tables by part", async () => {
    expect(
      (await runMeasureChecks(schema, model(), async () => row({ parts: 1 }))).find(
        (c) => c.check === "M2",
      )?.outcome,
    ).toBe("skipped");
    expect(
      (
        await runMeasureChecks(
          {
            ...schema,
            tables: schema.tables.map((table) => ({ ...table, partitionKey: undefined })),
          },
          model("sum", false),
          async () => row(),
        )
      ).find((c) => c.check === "M2"),
    ).toMatchObject({ outcome: "passed" });
    const tenant = model();
    Object.assign(tenant.datasets[0]!, { tenant: { kind: "required", field: "tenant_id" } });
    const query = vi.fn<VerificationQuery>(async () => row());
    expect(
      (await runMeasureChecks(schema, tenant, query)).every((c) => c.outcome === "skipped"),
    ).toBe(true);
    expect(query).not.toHaveBeenCalled();
  });
  it("distinguishes a nonqueryable relationship from skipped applicable checks", async () => {
    const contract = model();
    Object.assign(contract.datasets[0]!.relationships[0]!, { queryable: false });
    const checks = await runMeasureChecks(schema, contract, async () => row());
    expect(checks.find((c) => c.check === "J1")).toMatchObject({
      applicable: false,
      outcome: "skipped",
      proof: null,
    });
  });
  it("runs a plan of ordinary size whole, past the old 100-query cap", async () => {
    const contract = model("countDistinct", false);
    Object.assign(contract.datasets[0]!, {
      measures: Array.from({ length: 60 }, (_, i) => ({
        ...contract.datasets[0]!.measures[0]!,
        name: `m${i}`,
      })),
    });
    const query = vi.fn<VerificationQuery>(async () => row());
    const checks = await runMeasureChecks(schema, contract, query);
    expect(checks).toHaveLength(120);
    expect(query).toHaveBeenCalledTimes(120);
    expect(checks.some((c) => /budget exhausted/.test(c.reason ?? ""))).toBe(false);
  });
  it("covers every cell while stopping a runaway plan at the query ceiling", async () => {
    const contract = model("countDistinct", false);
    Object.assign(contract.datasets[0]!, {
      measures: Array.from({ length: 250 }, (_, i) => ({
        ...contract.datasets[0]!.measures[0]!,
        name: `m${i}`,
      })),
    });
    const query = vi.fn<VerificationQuery>(async () => row());
    const checks = await runMeasureChecks(schema, contract, query);
    expect(checks).toHaveLength(500);
    expect(query).toHaveBeenCalledTimes(MEASURE_CHECK_LIMITS.maxQueries);
    expect(checks.filter((c) => c.outcome === "skipped")).toHaveLength(100);
  });
  it("re-checks a measure whose sample held none of its rows on the rows it counts", async () => {
    const keyed = {
      ...schema,
      tables: schema.tables.map((table) =>
        table.name === "orders"
          ? {
              ...table,
              sortingKey: "tenant, created_at",
              columns: [
                ...table.columns,
                { name: "tenant", type: "UInt32", supported: true, comment: "" },
                { name: "created_at", type: "DateTime", supported: true, comment: "" },
              ],
            }
          : table,
      ),
    };
    // The first rows in sort order have no amounts; the rows with one do.
    const query = vi.fn<VerificationQuery>(async (sql) =>
      /WHERE isNotNull\(`amount`\) ORDER BY/.test(sql) ? row() : row({ populated: "0" }),
    );
    const checks = await runMeasureChecks(keyed, model("sum", false), query);
    expect(checks.map((c) => [c.check, c.outcome])).toEqual([
      ["M1", "passed"],
      ["M2", "passed"],
    ]);
    // Two ordinary checks, then the same two on the counted sample.
    expect(query).toHaveBeenCalledTimes(4);
  });
  it("doesn't rerun a join check that hit the memory cap for the next measure on that join", async () => {
    const contract = model("countDistinct");
    Object.assign(contract.datasets[0]!, {
      measures: Array.from({ length: 3 }, (_, i) => ({
        ...contract.datasets[0]!.measures[0]!,
        name: `m${i}`,
      })),
    });
    const memory = new ClickHouseConnectionError("Query memory limit exceeded", 241);
    const query = vi.fn<VerificationQuery>(async (sql) => {
      if (/ALL LEFT JOIN/.test(sql)) throw memory;
      return row();
    });
    const checks = await runMeasureChecks(schema, contract, query);
    const joins = checks.filter((c) => c.check === "J1");
    expect(joins).toHaveLength(3);
    expect(joins.every((c) => /memory limit for onboarding checks/.test(c.reason ?? ""))).toBe(
      true,
    );
    expect(query.mock.calls.filter(([sql]) => /ALL LEFT JOIN/.test(sql))).toHaveLength(1);
  });
  it("uses canonical fingerprints across JSONB key ordering and legacy endpoint normalization", () => {
    const contract = model();
    const dataset = contract.datasets[0]!;
    Object.assign(dataset, {
      endpoint: {
        access: { kind: "authenticated", roles: [], scopes: [] },
        tenant: { kind: "not-required" },
      },
    });
    const normalized = {
      ...contract,
      datasets: [
        {
          ...dataset,
          endpoint: { ...dataset.endpoint!, path: "/api/analytics/datasets/orders/query" },
        },
        contract.datasets[1]!,
      ],
    };
    const reordered = JSON.parse(JSON.stringify(normalized), (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).reverse())
        : value,
    );
    expect(measureCheckFingerprint(contract, schema)).toBe(
      measureCheckFingerprint(reordered, schema),
    );
  });
  it("invalidates proof for model or physical schema changes but not other proof data", () => {
    const contract = model();
    const hash = measureCheckFingerprint(contract, schema);
    expect(measureCheckFingerprint(contract, { ...schema, measureChecks: [] })).toBe(hash);
    expect(measureCheckFingerprint(model("count"), schema)).not.toBe(hash);
    expect(measureCheckFingerprint(contract, { ...schema, database: "other" })).not.toBe(hash);
  });
});

describe("reusing stored measure checks", () => {
  it("reuses results for the same model and schema, but reruns stale or unfinished ones", async () => {
    const contract = model();
    const checks = await runMeasureChecks(schema, contract, async () => row());
    expect(reusableMeasureChecks(checks, contract, schema)).toBe(checks);
    expect(reusableMeasureChecks(undefined, contract, schema)).toBeNull();
    // Another model: its checks don't stand for this one.
    expect(reusableMeasureChecks(checks, model("count"), schema)).toBeNull();
    // A run cut short by its budget, a dropped connection or a refusal reruns.
    for (const reason of [
      "Verification budget exhausted; this cell is unverified.",
      "ClickHouse could not be reached during this check. No verification claim was made.",
      "Query refused, exceeded a limit, or returned an incomplete/non-numeric result.",
      "ClickHouse rejected the check query (error 47). No verification claim was made.",
      "The check returned a result hypequery couldn't read as one number. No verification claim was made.",
      "No tenant could be picked to check within: it ran out of time or memory. This cell is unverified.",
    ])
      expect(
        reusableMeasureChecks([{ ...checks[0]!, reason }, ...checks.slice(1)], contract, schema),
      ).toBeNull();
  });
});
