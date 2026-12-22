import { describe, expect, it } from "vitest";
import {
  applyQueryTransforms,
  executionQuery,
  firstRowsNote,
  transformedFromFirstRows,
  transformExecutionQuery,
  transformFormats,
  transformQueryShape,
  transformResultFields,
} from "./transforms";
import { tileQuerySchema } from "./document";

describe("query result transforms", () => {
  it("derives a ratio and ranks the top countries within every device", () => {
    const rows = [
      { device: "desktop", country: "ES", events: 120, users: 30 },
      { device: "desktop", country: "FR", events: 150, users: 50 },
      { device: "desktop", country: "DE", events: 40, users: 20 },
      { device: "mobile", country: "ES", events: 300, users: 50 },
      { device: "mobile", country: "FR", events: 90, users: 30 },
      { device: "mobile", country: "DE", events: 80, users: 20 },
    ];
    const result = applyQueryTransforms(rows, [
      {
        op: "derive",
        name: "events_per_user",
        operator: "divide",
        left: "events",
        right: "users",
      },
      {
        op: "topN",
        partitionBy: ["device"],
        orderBy: "events_per_user",
        direction: "desc",
        limit: 2,
        rankAs: "device_rank",
      },
    ]);
    expect(result).toEqual([
      { ...rows[0], events_per_user: 4, device_rank: 1 },
      { ...rows[1], events_per_user: 3, device_rank: 2 },
      { ...rows[3], events_per_user: 6, device_rank: 1 },
      { ...rows[5], events_per_user: 4, device_rank: 2 },
    ]);
  });

  it("compares two explicit periods for every group", () => {
    const result = applyQueryTransforms(
      [
        { quarter: "2026-Q2", plan: "pro", revenue: 80 },
        { quarter: "2026-Q3", plan: "pro", revenue: 100 },
        { quarter: "2026-Q2", plan: "free", revenue: 0 },
        { quarter: "2026-Q3", plan: "free", revenue: 10 },
      ],
      [
        {
          op: "compare",
          periodField: "quarter",
          current: "2026-Q3",
          previous: "2026-Q2",
          measures: ["revenue"],
          groupBy: ["plan"],
        },
      ],
    );
    expect(result).toEqual([
      {
        plan: "pro",
        revenue_current: 100,
        revenue_previous: 80,
        revenue_change: 20,
        revenue_change_percent: 0.25,
      },
      {
        plan: "free",
        revenue_current: 10,
        revenue_previous: 0,
        revenue_change: 10,
        revenue_change_percent: null,
      },
    ]);
  });

  it("reads ClickHouse's quoted 64-bit integers as numbers", () => {
    const rows = [
      { country: "ES", events: "9", users: "3" },
      { country: "FR", events: "120", users: "40" },
      { country: "DE", events: "10", users: "" },
    ];
    expect(
      applyQueryTransforms(rows, [
        { op: "derive", name: "per_user", operator: "divide", left: "events", right: "users" },
        { op: "topN", partitionBy: [], orderBy: "events", direction: "desc", limit: 2 },
      ]),
    ).toEqual([
      { ...rows[1], per_user: 3, rank: 1 },
      { ...rows[2], per_user: null, rank: 2 },
    ]);
    expect(
      applyQueryTransforms(
        [
          { period: "2026-01-01", plan: "pro", orders: "1200" },
          { period: "2026-02-01", plan: "pro", orders: "1500" },
        ],
        [
          {
            op: "compare",
            periodField: "period",
            current: "2026-02-01",
            previous: "2026-01-01",
            measures: ["orders"],
            groupBy: ["plan"],
          },
        ],
      ),
    ).toEqual([
      {
        plan: "pro",
        orders_current: 1500,
        orders_previous: 1200,
        orders_change: 300,
        orders_change_percent: 0.25,
      },
    ]);
  });

  it("fails closed for invalid arithmetic and strips transforms before execution", () => {
    const query = {
      measures: ["events", "users"],
      transforms: [
        {
          op: "derive" as const,
          name: "ratio",
          operator: "divide" as const,
          left: "events",
          right: "users",
        },
      ],
    };
    expect(applyQueryTransforms([{ events: 1, users: 0 }], query.transforms)).toEqual([
      { events: 1, users: 0, ratio: null },
    ]);
    expect(executionQuery(query)).toEqual({ measures: ["events", "users"] });
    expect(transformExecutionQuery(query)).toEqual({
      measures: ["events", "users"],
      limit: 10_000,
    });
    expect(transformQueryShape(query)).toEqual({
      dimensions: [],
      measures: ["ratio"],
    });
    expect(transformResultFields(query)).toEqual(["events", "users", "ratio"]);
  });

  it("orders capped transform input by its grouping columns unless the query orders it", () => {
    const derive = {
      op: "derive" as const,
      name: "ratio",
      operator: "divide" as const,
      left: "events",
      right: "users",
    };
    const grouped = {
      by: "month",
      dimensions: ["country", "device"],
      measures: ["events", "users"],
      transforms: [derive],
    };
    expect(transformExecutionQuery(grouped)).toEqual({
      by: "month",
      dimensions: ["country", "device"],
      measures: ["events", "users"],
      orderBy: [
        { field: "period", direction: "asc" },
        { field: "country", direction: "asc" },
        { field: "device", direction: "asc" },
      ],
      limit: 10_000,
    });
    // Without `by`, the dimensions alone.
    expect(
      transformExecutionQuery({ ...grouped, by: undefined, dimensions: ["country"] }).orderBy,
    ).toEqual([{ field: "country", direction: "asc" }]);
    // The query's own order is kept as it is.
    const ordered = { ...grouped, orderBy: [{ field: "events", direction: "desc" as const }] };
    expect(transformExecutionQuery(ordered).orderBy).toEqual(ordered.orderBy);
    // No transforms: the query goes as asked, unordered and uncapped.
    expect(transformExecutionQuery({ ...grouped, transforms: undefined })).not.toHaveProperty(
      "orderBy",
    );
  });

  it("describes compare output for charts and exports", () => {
    const query = {
      dimensions: ["quarter", "plan"],
      measures: ["revenue"],
      transforms: [
        {
          op: "compare" as const,
          periodField: "quarter",
          current: "2026-Q3",
          previous: "2026-Q2",
          measures: ["revenue"],
          groupBy: ["plan"],
        },
      ],
    };
    expect(transformQueryShape(query)).toEqual({
      dimensions: ["plan"],
      measures: ["revenue_current", "revenue_previous", "revenue_change", "revenue_change_percent"],
    });
    expect(transformResultFields(query)).toEqual([
      "plan",
      "revenue_current",
      "revenue_previous",
      "revenue_change",
      "revenue_change_percent",
    ]);
  });

  it("refuses a compare whose groupBy leaves out a dimension", () => {
    const compare = {
      op: "compare" as const,
      periodField: "period",
      current: "2026-02-01",
      previous: "2026-01-01",
      measures: ["revenue"],
    };
    const refused = tileQuerySchema.safeParse({
      dimensions: ["plan", "country"],
      measures: ["revenue"],
      by: "month",
      transforms: [{ ...compare, groupBy: ["plan"] }],
    });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues).toEqual([
      expect.objectContaining({
        path: ["transforms"],
        message: expect.stringMatching(/missing: country\. Add it to the compare's groupBy/),
      }),
    ]);
    expect(
      tileQuerySchema.safeParse({
        dimensions: ["plan", "country"],
        measures: ["revenue"],
        by: "month",
        transforms: [{ ...compare, groupBy: ["plan", "country"] }],
      }).success,
    ).toBe(true);
    // With `by`, the period column is a dimension too, unless it is the periodField.
    expect(
      tileQuerySchema.safeParse({
        dimensions: ["quarter", "plan"],
        measures: ["revenue"],
        by: "month",
        transforms: [{ ...compare, periodField: "quarter", groupBy: ["plan"] }],
      }).success,
    ).toBe(false);
    // derive and topN keep the dimensions; a compare narrows them to its groupBy.
    const chained = (groupBy: string[]) =>
      tileQuerySchema.safeParse({
        dimensions: ["plan", "country"],
        measures: ["revenue"],
        by: "month",
        transforms: [
          { op: "derive", name: "double", operator: "add", left: "revenue", right: "revenue" },
          { ...compare, groupBy: ["plan", "country"] },
          { op: "topN", orderBy: "revenue_change", limit: 3 },
          {
            ...compare,
            periodField: "country",
            current: "ES",
            previous: "FR",
            measures: ["revenue_change"],
            groupBy,
          },
        ],
      }).success;
    expect(chained(["plan"])).toBe(true);
    expect(chained([])).toBe(false);
  });

  it("accepts only the bounded transform language", () => {
    expect(
      tileQuerySchema.safeParse({
        measures: ["events", "users"],
        transforms: [
          { op: "derive", name: "ratio", operator: "divide", left: "events", right: "users" },
        ],
      }).success,
    ).toBe(true);
    expect(
      tileQuerySchema.safeParse({
        measures: ["events"],
        transforms: [{ op: "derive", name: "x", expression: "process.exit()" }],
      }).success,
    ).toBe(false);
  });
});

describe("transforms over a capped result", () => {
  const compare = {
    op: "compare" as const,
    periodField: "period",
    current: "2026-02-01",
    previous: "2026-01-01",
    measures: ["revenue"],
    groupBy: [],
  };
  const derive = {
    op: "derive" as const,
    name: "per_order",
    operator: "divide" as const,
    left: "revenue",
    right: "orders",
  };

  it("names the first rows a compare or topN covered when more matched", () => {
    const query = { by: "month", measures: ["revenue"], transforms: [compare] };
    expect(transformedFromFirstRows(query, 10_000, { hasMore: true })).toBe(10_000);
    // Without the gateway's page, rows that fill the limit are taken as capped.
    expect(transformedFromFirstRows({ ...query, limit: 50 }, 50)).toBe(50);
    // With it, the page says: exactly the limit, and no more matched, is whole.
    expect(transformedFromFirstRows({ ...query, limit: 50 }, 50, { hasMore: false })).toBeNull();
    expect(transformedFromFirstRows({ ...query, limit: 50 }, 50, { hasMore: true })).toBe(50);
    expect(transformedFromFirstRows(query, 24, { hasMore: false })).toBeNull();
    expect(firstRowsNote(10_000)).toBe(
      "Calculated from the first 10,000 rows only: more rows matched, so the comparisons and rankings may be incomplete.",
    );
  });

  it("leaves derive alone: it works row by row", () => {
    expect(
      transformedFromFirstRows({ measures: ["revenue"], transforms: [derive] }, 10_000, {
        hasMore: true,
      }),
    ).toBeNull();
  });
});

describe("calculation columns", () => {
  const query = {
    by: "month",
    dimensions: ["country"],
    measures: ["revenue"],
    calculations: [
      { name: "mom", compare: { to: "previousPeriod" as const, measures: ["revenue"] } },
      { name: "revenue_share", share: { measure: "revenue" } },
      { name: "revenue_rank", rank: { measure: "revenue" } },
    ],
  };

  it("follow the measures in the result, as Core returns them", () => {
    expect(transformResultFields(query)).toEqual([
      "period",
      "country",
      "revenue",
      "revenue_previous",
      "revenue_change",
      "revenue_change_pct",
      "revenue_share",
      "revenue_rank",
    ]);
  });

  it("are drawn with the measures, except a rank and a compare's absolute change, which read in the table", () => {
    expect(transformQueryShape(query).measures).toEqual([
      "revenue",
      "revenue_previous",
      "revenue_change_pct",
      "revenue_share",
    ]);
  });

  it("read as their measure, a ratio as a percent, a change signed and a rank as a whole number", () => {
    const usd = { kind: "currency" as const, currency: "USD" };
    expect(transformFormats(query, { revenue: usd })).toEqual({
      revenue_previous: usd,
      revenue_change: { ...usd, signed: true },
      revenue_change_pct: { kind: "percent", decimals: 1, fraction: true, signed: true },
      revenue_share: { kind: "percent", decimals: 1, fraction: true },
      revenue_rank: { kind: "number", decimals: 0 },
    });
  });
});
