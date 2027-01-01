import { describe, expect, it } from "vitest";
import type { AnalysisTile, ChartSpec } from "@/lib/analyses/document";
import { chartWithModel } from "./chart-labels";
import { memoryRunner, periodOf, type MemoryDataset } from "./memory-dataset.fixture";
import type { DashboardDatasetFilters } from "./tile-query";
import { fittingGrain, periodSpan } from "./tile-periods";
import {
  membership,
  OTHER,
  project,
  runTile,
  TileQueryError,
  type RuntimeQuery,
  type TilePlan,
  type TileRequest,
} from "./tile-runner";

// 2,000 orders: 300 customers, 5 regions, 4 plans, over three years of days.
const REGIONS = ["AMER", "EMEA", "APAC", "LATAM", "ANZ"];
const PLANS = ["free", "team", "business", "enterprise"];
const rows = Array.from({ length: 2000 }, (_, index) => {
  const customer = `c${String((index * 7919) % 300).padStart(3, "0")}`;
  const day = new Date(Date.UTC(2023, 0, 1) + ((index * 37) % 1095) * 86_400_000);
  return {
    customer,
    region: REGIONS[index % 5],
    plan: PLANS[(index * 3) % 4],
    day: day.toISOString(),
    // Skewed, so the ranking matters and ties are rare.
    revenue: ((index * 7919) % 300) * 3 + (index % 17),
  };
});

const dataset: MemoryDataset = {
  rows,
  measures: {
    revenue: { kind: "sum", field: "revenue" },
    orders: { kind: "count" },
    avg_order: { kind: "avg", field: "revenue" },
    customers: { kind: "distinct", field: "customer" },
    // A snapshot: the latest order's revenue, like a unit's latest headcount.
    latest: { kind: "argMax", field: "revenue", by: "day" },
  },
  filters: { customer: "customer", region: "region", plan: "plan", ordered_at: "day" },
  time: "day",
};

const option = (name: string, field: string | null = name) => ({
  name,
  label: name,
  operators: ["eq", "in", "notIn"] as const,
  type: "string" as const,
  field,
});
const catalog: DashboardDatasetFilters = {
  dataset: "orders",
  dateFilter: "ordered_at",
  filters: [
    option("customer"),
    option("region"),
    option("plan"),
    option("account.segment", "account.segment"),
  ],
  countMeasure: "orders",
};

const sum = (values: readonly Record<string, unknown>[], field = "revenue") =>
  values.reduce((total, row) => total + Number(row[field] ?? 0), 0);
const totalRevenue = sum(rows);

function plan(
  query: AnalysisTile["query"],
  chart: ChartSpec,
  options: {
    request?: TileRequest;
    range?: TilePlan["range"];
    catalog?: DashboardDatasetFilters;
    oneRow?: TilePlan["oneRow"];
  } = {},
) {
  const runner = memoryRunner(dataset);
  const tile: AnalysisTile = { id: "t", title: "T", dataset: "orders", query, chart };
  const input: TilePlan = {
    tile,
    chart: { additive: ["revenue", "orders"], ...chart },
    base: query,
    catalog: options.catalog ?? catalog,
    timeFields: new Set(["day"]),
    range: options.range ?? null,
    request: options.request ?? {},
    run: runner.run,
    ...(options.oneRow ? { oneRow: options.oneRow } : {}),
  };
  return { input, runner };
}

describe("a chart's own top N", () => {
  const top = (query: Partial<AnalysisTile["query"]>, display?: ChartSpec["display"]) => {
    const tile = {
      id: "t",
      title: "T",
      dataset: "orders",
      query: { dimensions: ["customer"], measures: ["revenue", "orders"], ...query },
      chart: { type: "bar" as const, x: "customer", ...(display ? { display } : {}) },
    };
    // Planned as the dashboard plans it, so the chart and the query agree on how many.
    const { input } = plan(tile.query, chartWithModel(tile, undefined));
    return runTile(input);
  };

  it("keeps as many as asked, past the chart's usual 15, with no Other", async () => {
    const result = await top({ orderBy: [{ field: "revenue", direction: "desc" }], limit: 20 });
    expect(result.rows).toHaveLength(20);
    expect(result.rows.some((row) => row.customer === OTHER)).toBe(false);
    expect(result.notes).toEqual([]);
  });

  it("ranks by the measure it names, not the first, however the chart then orders them", async () => {
    const byRevenue = await top({ orderBy: [{ field: "revenue", direction: "desc" }], limit: 5 });
    const lowest = { orderBy: [{ field: "revenue", direction: "asc" as const }], limit: 5 };
    const bottom = await top(lowest);
    const highest = (result: typeof bottom) =>
      Math.max(...result.rows.map((row) => Number(row.revenue)));
    expect(highest(bottom)).toBeLessThan(highest(byRevenue));
    const named = (result: typeof bottom) => result.rows.map((row) => row.customer).sort();
    // By name is how they're shown, not which are kept.
    expect(
      named(
        await top(
          { orderBy: [{ field: "revenue", direction: "desc" }], limit: 5 },
          { order: "label" },
        ),
      ),
    ).toEqual(named(byRevenue));
  });

  it("draws at most 50, saying more matched", async () => {
    const result = await top({ orderBy: [{ field: "revenue", direction: "desc" }], limit: 200 });
    expect(result.rows).toHaveLength(50);
    expect(result.notes).toEqual(["The first 50; more matched."]);
  });
});

describe("bars over a high-cardinality field", () => {
  it("draws the top 15 and an exact Other from a notIn query", async () => {
    const { input, runner } = plan(
      { dimensions: ["customer"], measures: ["revenue"] },
      { type: "bar", x: "customer" },
    );
    const result = await runTile(input);
    expect(result.rows).toHaveLength(16);
    expect(result.rows.at(-1)?.customer).toBe(OTHER);
    // The bars and Other add up to every order's revenue.
    expect(sum(result.rows)).toBe(totalRevenue);
    // Top 15 really are the largest customers.
    const byCustomer = new Map<string, number>();
    for (const row of rows)
      byCustomer.set(row.customer, (byCustomer.get(row.customer) ?? 0) + row.revenue);
    const top = [...byCustomer.values()].sort((a, b) => b - a).slice(0, 15);
    expect(result.rows.slice(0, 15).map((row) => row.revenue)).toEqual(top);
    // Never more rows asked for than the budget and one.
    expect(Math.max(...runner.queries.map((query) => query.limit ?? 0))).toBeLessThanOrEqual(16);
  });

  it("does not regroup rows excluded by having into Other", async () => {
    const { input, runner } = plan(
      {
        dimensions: ["customer"],
        measures: ["revenue"],
        having: [{ measure: "revenue", operator: "gte", value: 1_000 }],
      },
      { type: "bar", x: "customer" },
    );
    const result = await runTile(input);
    expect(result.rows).toHaveLength(15);
    expect(result.rows.some((row) => row.customer === OTHER)).toBe(false);
    // The first rows only, with no note about why "Other" is missing.
    expect(result.notes).toEqual(["The first 15; more matched."]);
    expect(runner.queries).toHaveLength(1);
    expect(runner.queries[0]?.having).toEqual([
      { measure: "revenue", operator: "gte", value: 1_000 },
    ]);
  });

  it("works out Other for averages exactly, where subtracting would be wrong", async () => {
    const { input } = plan(
      { dimensions: ["customer"], measures: ["avg_order"] },
      { type: "bar", x: "customer" },
    );
    const result = await runTile(input);
    const other = result.rows.find((row) => row.customer === OTHER)!;
    const shown = new Set(result.rows.slice(0, 15).map((row) => row.customer));
    const rest = rows.filter((row) => !shown.has(row.customer));
    expect(other.avg_order).toBeCloseTo(sum(rest) / rest.length, 9);
  });

  it("falls back to total minus the top for additive measures when the field can't be filtered", async () => {
    const { input } = plan(
      { dimensions: ["customer"], measures: ["revenue", "avg_order"] },
      { type: "bar", x: "customer" },
      { catalog: { ...catalog, filters: [option("region")] } },
    );
    const result = await runTile(input);
    const other = result.rows.at(-1)!;
    expect(other.customer).toBe(OTHER);
    expect(sum(result.rows)).toBe(totalRevenue);
    // The average can't be derived from the top, so it is left blank.
    expect(other.avg_order).toBeUndefined();
  });

  it("says so when nothing can be summed or filtered", async () => {
    const { input } = plan(
      { dimensions: ["customer"], measures: ["avg_order"] },
      { type: "bar", x: "customer" },
      { catalog: { ...catalog, filters: [] } },
    );
    const result = await runTile(input);
    expect(result.rows).toHaveLength(15);
    expect(result.notes.join(" ")).toMatch(/can't be summed/);
  });

  it("keeps a tile's own top N without an Other, and honours topN", async () => {
    const own = await runTile(
      plan(
        {
          dimensions: ["customer"],
          measures: ["revenue"],
          orderBy: [{ field: "revenue", direction: "desc" }],
          limit: 5,
        },
        { type: "bar", x: "customer" },
      ).input,
    );
    expect(own.rows).toHaveLength(5);
    expect(own.rows.some((row) => row.customer === OTHER)).toBe(false);
    const top = await runTile(
      plan(
        { dimensions: ["customer"], measures: ["revenue"] },
        { type: "pie", x: "customer", display: { topN: 4 } },
      ).input,
    );
    expect(top.rows).toHaveLength(5);
    expect(sum(top.rows)).toBe(totalRevenue);
  });

  it("gives a funnel no Other step", async () => {
    const result = await runTile(
      plan({ dimensions: ["customer"], measures: ["orders"] }, { type: "funnel", x: "customer" })
        .input,
    );
    expect(result.rows).toHaveLength(12);
    expect(result.notes[0]).toMatch(/first 12/);
  });

  it("returns everything when it fits, in one query", async () => {
    const { input, runner } = plan(
      { dimensions: ["region"], measures: ["revenue"] },
      { type: "bar", x: "region" },
    );
    const result = await runTile(input);
    expect(result.rows).toHaveLength(5);
    expect(runner.queries).toHaveLength(1);
  });
});

describe("splits", () => {
  it("ranks the split, filters the chart to it and adds exact Other series", async () => {
    const { input } = plan(
      { dimensions: ["region", "customer"], measures: ["revenue"] },
      { type: "bar", x: "region", series: "customer" },
    );
    const result = await runTile(input);
    const series = new Set(result.rows.map((row) => row.customer));
    expect(series.size).toBe(7);
    expect(series.has(OTHER)).toBe(true);
    expect(sum(result.rows)).toBe(totalRevenue);
    for (const region of REGIONS) {
      const expected = sum(rows.filter((row) => row.region === region));
      expect(sum(result.rows.filter((row) => row.region === region))).toBe(expected);
    }
  });

  it("returns a split's categories largest first, as the chart draws them", async () => {
    const drawn = async (order?: "value-asc") => {
      const { input } = plan(
        { dimensions: ["region", "customer"], measures: ["revenue"] },
        { type: "bar", x: "region", series: "customer", ...(order ? { display: { order } } : {}) },
      );
      return [...new Set((await runTile(input)).rows.map((row) => row.region))];
    };
    const revenue = (region: string) => sum(rows.filter((row) => row.region === region));
    const largest = [...REGIONS].sort((a, b) => revenue(b) - revenue(a));
    expect(await drawn()).toEqual(largest);
    expect(await drawn("value-asc")).toEqual(largest.reverse());
  });

  it("adds Other on both axes, with the corner, when both overflow", async () => {
    const { input } = plan(
      { dimensions: ["customer", "plan"], measures: ["revenue"] },
      { type: "heatmap", x: "customer", series: "plan" },
    );
    const result = await runTile(input);
    expect(sum(result.rows)).toBe(totalRevenue);
    const columns = new Set(result.rows.map((row) => row.customer));
    expect(columns.size).toBe(61);
  });
});

describe("over time", () => {
  it("steps the grain up until the periods fit, by the date range", async () => {
    const range = { from: "2023-01-01T00:00:00.000Z", to: "2026-01-01T00:00:00.000Z" };
    const { input, runner } = plan(
      { measures: ["revenue"], by: "day" },
      { type: "line", x: "period" },
      { range },
    );
    const result = await runTile(input);
    expect(result.grain).toBe("week");
    expect(runner.queries.every((query) => query.by === "week")).toBe(true);
    expect(result.rows.length).toBeLessThanOrEqual(500);
    expect(sum(result.rows)).toBe(totalRevenue);
    // The axis shows weeks: no note says so.
    expect(result.notes).toEqual([]);
  });

  it("steps by asking when no range bounds it", async () => {
    const { input, runner } = plan(
      { measures: ["revenue"], by: "day" },
      { type: "bar", x: "period" },
    );
    const result = await runTile(input);
    // 1,095 days and 157 weeks: a bar's 400 points (a year of days, the chart
    // scrolls past its width) first fit by week.
    expect(result.grain).toBe("week");
    expect(runner.queries.map((query) => query.by)).toEqual(["day", "week"]);
    expect(result.rows.length).toBeGreaterThan(150);
    expect(result.rows[0]?.period).toBe(periodOf(rows[0]!.day, "week"));
  });

  it("splits over time by the top series with an Other line", async () => {
    const { input } = plan(
      { dimensions: ["customer"], measures: ["revenue"], by: "month" },
      { type: "line", x: "period", series: "customer" },
    );
    const result = await runTile(input);
    expect(new Set(result.rows.map((row) => row.customer)).size).toBe(7);
    expect(sum(result.rows)).toBe(totalRevenue);
  });

  it("groups a stored minute tile by day, the finest dashboards serve", async () => {
    const { input, runner } = plan(
      {
        measures: ["revenue"],
        // Saved before tiles were held to chat's grains (day to year); such tiles still run.
        by: "minute" as unknown as "day",
        // The week the view's range bounds it to, as `tileQuery` adds it.
        filters: [
          {
            kind: "comparison",
            operator: "gte",
            left: { kind: "reference", name: "ordered_at" },
            right: { kind: "literal", value: "2025-01-01" },
          },
          {
            kind: "comparison",
            operator: "lt",
            left: { kind: "reference", name: "ordered_at" },
            right: { kind: "literal", value: "2025-01-08" },
          },
        ],
      },
      { type: "line", x: "period" },
      { range: { from: "2025-01-01T00:00:00Z", to: "2025-01-08T00:00:00Z" } },
    );
    const result = await runTile(input);
    expect(runner.queries[0]!.by).toBe("day");
    // The axis shows days: no note says so.
    expect(result.notes).toEqual([]);
  });

  it("picks the finest grain that fits", () => {
    const range = { from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" };
    expect(fittingGrain(range, "day", 120)).toBe("day");
    expect(fittingGrain(range, "day", 10)).toBe("week");
    expect(fittingGrain(null, "day", 10)).toBe("day");
  });
});

describe("tables", () => {
  const query = { dimensions: ["customer"], measures: ["revenue", "orders"] };

  it("pages and sorts in the query", async () => {
    const { input, runner } = plan(
      query,
      { type: "table" },
      {
        request: { page: { offset: 25, limit: 25 }, sort: { field: "revenue", direction: "desc" } },
      },
    );
    const result = await runTile(input);
    expect(result.rows).toHaveLength(25);
    expect(result.page).toEqual({ offset: 25, limit: 25, hasMore: true });
    expect(runner.queries[0]).toMatchObject({ offset: 25, limit: 26 });
    const revenues = result.rows.map((row) => Number(row.revenue));
    expect([...revenues].sort((a, b) => b - a)).toEqual(revenues);
  });

  it("totals every matching row, not the page", async () => {
    const { input } = plan(query, { type: "table", table: { totals: "bottom" } });
    const result = await runTile(input);
    expect(result.totals).toEqual({ revenue: totalRevenue, orders: rows.length });
  });

  it("totals only the measures that add up, and says the others have none", async () => {
    // A headcount kept as argMax: recomputing it over every row returns one unit's value.
    const { input, runner } = plan(query, {
      type: "table",
      additive: ["orders"],
      table: { totals: "bottom" },
    });
    const result = await runTile(input);
    expect(result.totals).toEqual({ orders: rows.length });
    expect(runner.queries.at(-1)!.measures).toEqual(["orders"]);
    expect(result.notes.join(" ")).toMatch(/only the measures that sum/);
  });

  it("stops ranking a pivot's columns when its rows' page fails", async () => {
    const { input } = plan(
      { dimensions: ["region", "customer"], measures: ["revenue"] },
      { type: "pivot", x: "region", series: "customer" },
    );
    let ranking: AbortSignal | undefined;
    const run: TilePlan["run"] = (_dataset, query, signal) => {
      if (query.dimensions?.[0] === "region")
        return Promise.resolve({ ok: false, status: 400, message: "Refused." });
      ranking = signal;
      return new Promise((_, fail) => signal?.addEventListener("abort", () => fail(signal.reason)));
    };
    await expect(runTile({ ...input, run })).rejects.toThrow("Refused.");
    expect(ranking?.aborted).toBe(true);
  });

  it("gives a pivot no totals when its measure doesn't add up", async () => {
    const { input } = plan(
      { dimensions: ["region", "customer"], measures: ["revenue"] },
      { type: "pivot", x: "region", series: "customer", additive: [], table: { totals: "bottom" } },
    );
    const result = await runTile(input);
    expect(result.pivotTotals).toBeUndefined();
    expect(result.notes.join(" ")).toMatch(/only for measures that add up/);
  });

  it("does not show a regrouped total for rows selected by having", async () => {
    const { input, runner } = plan(
      {
        dimensions: ["customer"],
        measures: ["revenue"],
        having: [{ measure: "revenue", operator: "gte", value: 1_000 }],
      },
      { type: "table", table: { totals: "bottom" } },
    );
    const result = await runTile(input);
    expect(result.totals).toBeUndefined();
    expect(result.notes).toEqual([]);
    expect(runner.queries).toHaveLength(1);
  });

  it("knows the last page", async () => {
    const { input } = plan(
      query,
      { type: "table" },
      {
        request: { page: { offset: 290, limit: 25 } },
      },
    );
    const result = await runTile(input);
    expect(result.rows).toHaveLength(10);
    expect(result.page?.hasMore).toBe(false);
  });

  it("refuses to sort by something that isn't a column", async () => {
    const { input } = plan(
      query,
      { type: "table" },
      {
        request: { sort: { field: "secret", direction: "asc" } },
      },
    );
    await expect(runTile(input)).rejects.toBeInstanceOf(TileQueryError);
  });

  it("says what a query that hit its limit means, not Core's own sentence", async () => {
    const { input } = plan(query, { type: "table" });
    const failing: TilePlan = {
      ...input,
      run: async () => ({
        ok: false,
        status: 413,
        message: "The invocation budget was exceeded.",
        category: "budget-exceeded",
        code: "HQ_SEMANTIC_BUDGET_EXCEEDED",
      }),
    };
    const error = await runTile(failing).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TileQueryError);
    expect((error as TileQueryError).message).toBe("The query timed out");
    // The query service down isn't the database: only ClickHouse's own code blames ClickHouse.
    const down = (code?: string): TilePlan => ({
      ...input,
      run: async () => ({
        ok: false,
        status: 503,
        message: "The executor is unavailable.",
        category: "executor-unavailable",
        ...(code ? { code } : {}),
      }),
    });
    await expect(runTile(down())).rejects.toThrow("The query service is unavailable");
    await expect(runTile(down("HQ_EXEC_CONNECTION_UNAVAILABLE"))).rejects.toThrow(
      "Couldn't reach ClickHouse",
    );
    // A specific refusal keeps its own words.
    const refused: TilePlan = {
      ...input,
      run: async () => ({
        ok: false,
        status: 400,
        message: 'Unknown field "secret".',
        category: "input-invalid",
      }),
    };
    await expect(runTile(refused)).rejects.toThrow('Unknown field "secret".');
  });

  it("orders every page totally, so pages never repeat or skip rows", async () => {
    const unsorted = plan(
      { dimensions: ["region", "plan"], measures: ["revenue"] },
      { type: "table" },
    );
    await runTile(unsorted.input);
    expect(unsorted.runner.queries[0]!.orderBy).toEqual([
      { field: "region", direction: "asc" },
      { field: "plan", direction: "asc" },
    ]);
    const sorted = plan(
      { dimensions: ["region", "plan"], measures: ["revenue"] },
      { type: "table" },
      { request: { sort: { field: "revenue", direction: "desc" } } },
    );
    await runTile(sorted.input);
    // Ties on revenue break by the grouped fields.
    expect(sorted.runner.queries[0]!.orderBy).toEqual([
      { field: "revenue", direction: "desc" },
      { field: "region", direction: "asc" },
      { field: "plan", direction: "asc" },
    ]);
  });

  it("caps the page size", async () => {
    const { input } = plan(
      query,
      { type: "table" },
      {
        request: { page: { offset: 0, limit: 5000 } },
      },
    );
    expect((await runTile(input)).rows).toHaveLength(100);
  });

  it("serves the table's default page when the request names none", async () => {
    const { input } = plan(query, { type: "table" });
    expect((await runTile(input)).page).toEqual({ offset: 0, limit: 10, hasMore: true });
  });
});

describe("deterministic transforms", () => {
  it("computes a ratio and top N within each partition before table paging", async () => {
    const { input, runner } = plan(
      {
        dimensions: ["region", "plan"],
        measures: ["revenue", "orders"],
        transforms: [
          {
            op: "derive",
            name: "revenue_per_order",
            operator: "divide",
            left: "revenue",
            right: "orders",
          },
          {
            op: "topN",
            partitionBy: ["region"],
            orderBy: "revenue_per_order",
            direction: "desc",
            limit: 2,
            rankAs: "plan_rank",
          },
        ],
      },
      { type: "table", table: { pageSize: 100 } },
    );
    const result = await runTile(input);
    expect(result.rows).toHaveLength(10);
    expect(new Set(result.rows.map((row) => row.region))).toEqual(new Set(REGIONS));
    for (const region of REGIONS)
      expect(
        result.rows.filter((row) => row.region === region).map((row) => row.plan_rank),
      ).toEqual([1, 2]);
    expect(runner.queries).toHaveLength(1);
    expect(runner.queries[0]).not.toHaveProperty("transforms");
    // Capped input is the same rows every run: ordered by its grouping columns.
    expect(runner.queries[0]).toMatchObject({
      orderBy: [
        { field: "region", direction: "asc" },
        { field: "plan", direction: "asc" },
      ],
    });
  });

  // The executor's rows as given, e.g. ClickHouse's quoted 64-bit integers.
  const transformedTable = (
    result: Record<string, unknown>[],
    sort: { field: string; direction: "asc" | "desc" },
  ) => {
    const query: AnalysisTile["query"] = {
      dimensions: ["region"],
      measures: ["orders"],
      transforms: [{ op: "topN", partitionBy: [], orderBy: "orders", direction: "desc", limit: 5 }],
    };
    const { input } = plan(query, { type: "table", table: { pageSize: 100, sort } });
    return runTile({ ...input, run: async () => ({ ok: true, rows: result }) });
  };

  it("sorts an empty transformed table by a transformed column", async () => {
    const result = await transformedTable([], { field: "rank", direction: "asc" });
    expect(result.rows).toEqual([]);
    await expect(transformedTable([], { field: "nope", direction: "asc" })).rejects.toThrow(
      'Can\'t sort by "nope"',
    );
  });

  it("sorts quoted integers as numbers, with no value last", async () => {
    const result = await transformedTable(
      [
        { region: "AMER", orders: "9" },
        { region: "EMEA", orders: null },
        { region: "APAC", orders: "10" },
        { region: "ANZ", orders: "100" },
      ],
      { field: "orders", direction: "asc" },
    );
    expect(result.rows.map((row) => row.region)).toEqual(["AMER", "APAC", "ANZ", "EMEA"]);
    expect(result.rows.map((row) => row.rank)).toEqual([3, 2, 1, 4]);
  });
});

describe("measures that read one row's value", () => {
  const oneRow = new Set(["latest"]);
  const otherRows = (rows: readonly Record<string, unknown>[], field: string) =>
    rows.filter((row) => row[field] === OTHER);

  it("draws no Other series over time for them, and keeps it for those that add up", async () => {
    const { input, runner } = plan(
      { dimensions: ["customer"], measures: ["latest"], by: "year" },
      { type: "line", x: "period", series: "customer" },
      { oneRow },
    );
    const result = await runTile(input);
    expect(otherRows(result.rows, "customer")).toEqual([]);
    // No query pools the rest: none filters the top customers out.
    expect(JSON.stringify(runner.queries)).not.toContain("notIn");

    const mixed = plan(
      { dimensions: ["customer"], measures: ["revenue", "latest"], by: "year" },
      { type: "line", x: "period", series: "customer" },
      { oneRow },
    );
    const rest = otherRows((await runTile(mixed.input)).rows, "customer");
    expect(rest.length).toBeGreaterThan(0);
    expect(rest.every((row) => row.latest === undefined && typeof row.revenue === "number")).toBe(
      true,
    );
  });

  it("ranks bars without an Other bar, and pivots without an Other column", async () => {
    const bars = plan(
      { dimensions: ["customer"], measures: ["latest"] },
      { type: "bar", x: "customer" },
      { oneRow },
    );
    const ranked = await runTile(bars.input);
    expect(ranked.rows).toHaveLength(15);
    expect(otherRows(ranked.rows, "customer")).toEqual([]);

    const split = plan(
      { dimensions: ["region", "customer"], measures: ["latest"] },
      { type: "bar", x: "region", series: "customer" },
      { oneRow },
    );
    expect(otherRows((await runTile(split.input)).rows, "customer")).toEqual([]);

    const pivot = plan(
      { dimensions: ["region", "customer"], measures: ["latest"] },
      { type: "pivot", x: "region", series: "customer" },
      { oneRow },
    );
    expect(otherRows((await runTile(pivot.input)).rows, "customer")).toEqual([]);
  });
});

describe("pivots", () => {
  it("pages rows, ranks columns with Other, and totals by query", async () => {
    const { input } = plan(
      { dimensions: ["customer", "region"], measures: ["revenue"] },
      { type: "pivot", x: "region", series: "customer", table: { totals: "bottom" } },
    );
    const result = await runTile(input);
    expect(result.page).toEqual({ offset: 0, limit: 25, hasMore: false });
    const columns = new Set(result.rows.map((row) => row.customer));
    expect(columns.size).toBe(41);
    expect(columns.has(OTHER)).toBe(true);
    expect(sum(result.rows)).toBe(totalRevenue);
    const totals = result.pivotTotals!;
    expect(totals.grand).toEqual({ revenue: totalRevenue });
    expect(sum(totals.rows)).toBe(totalRevenue);
    expect(sum(totals.columns)).toBe(totalRevenue);
  });

  it("pages its rows", async () => {
    const { input } = plan(
      { dimensions: ["customer", "plan"], measures: ["revenue"] },
      { type: "pivot", x: "customer", series: "plan" },
      { request: { page: { offset: 50, limit: 25 } } },
    );
    const result = await runTile(input);
    const customers = [...new Set(result.rows.map((row) => row.customer))].sort();
    expect(customers).toHaveLength(25);
    expect(customers[0]).toBe("c050");
    expect(result.page?.hasMore).toBe(true);
  });
});

describe("pivots with transforms", () => {
  const perOrder = {
    op: "derive" as const,
    name: "revenue_per_order",
    operator: "divide" as const,
    left: "revenue",
    right: "orders",
  };

  it("pages the pivot's rows over the transformed result, with totals that add up", async () => {
    const { input, runner } = plan(
      {
        dimensions: ["customer", "plan"],
        measures: ["revenue", "orders"],
        transforms: [perOrder],
      },
      {
        type: "pivot",
        x: "customer",
        series: "plan",
        y: ["revenue", "revenue_per_order"],
        table: { totals: "bottom" },
      },
      { request: { page: { offset: 25, limit: 25 } } },
    );
    const result = await runTile(input);
    expect(runner.queries).toHaveLength(1);
    expect(result.page).toEqual({ offset: 25, limit: 25, hasMore: true });
    const customers = [...new Set(result.rows.map((row) => row.customer))].sort();
    expect(customers).toHaveLength(25);
    expect(customers[0]).toBe("c025");
    // Every cell of the page's rows, not 25 flat rows.
    const onPage = rows.filter((row) => customers.includes(row.customer));
    expect(sum(result.rows)).toBe(sum(onPage));
    expect(result.rows.every((row) => typeof row.revenue_per_order === "number")).toBe(true);
    const totals = result.pivotTotals!;
    expect(totals.grand).toEqual({ revenue: totalRevenue });
    expect(totals.rows.map((row) => row.customer).sort()).toEqual(customers);
    expect(sum(totals.rows)).toBe(sum(onPage));
    expect(sum(totals.columns)).toBe(totalRevenue);
    // A ratio doesn't add up, so it has no total.
    expect(totals.rows.some((row) => "revenue_per_order" in row)).toBe(false);
  });

  it("keeps the top columns by the first measure, and says so", async () => {
    const { input } = plan(
      { dimensions: ["plan", "customer"], measures: ["revenue", "orders"], transforms: [perOrder] },
      { type: "pivot", x: "plan", series: "customer", y: ["revenue", "revenue_per_order"] },
    );
    const result = await runTile(input);
    const columns = new Set(result.rows.map((row) => row.customer));
    expect(columns.size).toBe(40);
    expect(columns.has(OTHER)).toBe(false);
    const byCustomer = new Map<string, number>();
    for (const row of rows)
      byCustomer.set(row.customer, (byCustomer.get(row.customer) ?? 0) + row.revenue);
    const top = [...byCustomer.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40);
    expect([...columns].sort()).toEqual(top.map(([customer]) => customer).sort());
    expect(result.notes).toContain("The top 40 of 300 columns by revenue.");
    expect(result.page).toEqual({ offset: 0, limit: 25, hasMore: false });
  });
});

describe("pivots past their first page", () => {
  it("lists each page's rows in order", async () => {
    const { input } = plan(
      { dimensions: ["customer", "plan"], measures: ["revenue"] },
      { type: "pivot", x: "customer", series: "plan" },
      { request: { page: { offset: 25, limit: 25 } } },
    );
    const listed = [...new Set((await runTile(input)).rows.map((row) => String(row.customer)))];
    const all = [...new Set(rows.map((row) => String(row.customer)))].sort();
    expect(listed).toEqual(all.slice(25, 50));
  });

  it("totals every row, not the page's, when the pivot has no split", async () => {
    const { input } = plan(
      { dimensions: ["customer"], measures: ["revenue", "orders"] },
      { type: "pivot", x: "customer", table: { totals: "bottom" } },
      { request: { page: { offset: 25, limit: 25 } } },
    );
    const result = await runTile(input);
    expect(result.rows).toHaveLength(25);
    expect(result.page?.hasMore).toBe(true);
    expect(result.pivotTotals).toEqual({
      rows: [],
      columns: [],
      grand: { revenue: totalRevenue, orders: rows.length },
    });
  });

  it("says why a pivot with no split has no totals", async () => {
    const { input } = plan(
      { dimensions: ["customer"], measures: ["avg_order"] },
      { type: "pivot", x: "customer", table: { totals: "bottom" } },
    );
    const result = await runTile(input);
    expect(result.pivotTotals).toBeUndefined();
    expect(result.notes.join(" ")).toMatch(/only for measures that add up/);
  });

  it("keeps the last page to its own rows", async () => {
    const { input } = plan(
      { dimensions: ["customer", "plan"], measures: ["revenue"] },
      { type: "pivot", x: "customer", series: "plan" },
      { request: { page: { offset: 275, limit: 25 } } },
    );
    const result = await runTile(input);
    expect(result.page?.hasMore).toBe(false);
    expect(new Set(result.rows.map((row) => row.customer)).size).toBe(25);
  });

  it("pages periods down the side by the time they span", async () => {
    const { input, runner } = plan(
      { dimensions: ["plan"], measures: ["revenue"], by: "month" },
      { type: "pivot", x: "period", series: "plan", table: { totals: "bottom" } },
      { request: { page: { offset: 10, limit: 10 } } },
    );
    const result = await runTile(input);
    const periods = [...new Set(result.rows.map((row) => String(row.period)))].sort();
    expect(periods).toHaveLength(10);
    expect(periods[0]).toBe("2023-11-01");
    // Exact per period, and the row totals match the cells.
    const inMonth = (month: string) => rows.filter((row) => periodOf(row.day, "month") === month);
    for (const period of periods)
      expect(sum(result.rows.filter((row) => row.period === period))).toBe(sum(inMonth(period)));
    expect(sum(result.pivotTotals!.rows)).toBe(sum(periods.flatMap(inMonth)));
    expect(
      runner.queries.some((query) =>
        query.filters?.some((filter) => "left" in filter && filter.left.name === "ordered_at"),
      ),
    ).toBe(true);
  });
});

describe("a period's span", () => {
  it("bounds the time field the periods bucket: the time key's when there is one", () => {
    const timed = { ...catalog, timeFilters: { ordered_at: "ordered_at", shipped_at: "shipped" } };
    const span = (timeKey?: string) =>
      periodSpan(timed, ["2026-01-01", "2026-02-01"], "month", timeKey)?.map((filter) =>
        "left" in filter ? [filter.left.name, filter.operator] : null,
      );
    expect(span()).toEqual([
      ["ordered_at", "gte"],
      ["ordered_at", "lt"],
    ]);
    expect(span("shipped_at")).toEqual([
      ["shipped", "gte"],
      ["shipped", "lt"],
    ]);
    // A time key with no filter bounding it can't be paged by span.
    expect(periodSpan(catalog, ["2026-01-01"], "month", "shipped_at")).toBeNull();
  });
});

describe("membership", () => {
  it("filters only by catalog-approved local and one-hop fields", () => {
    expect(membership(catalog, "region", ["EMEA"], true)).toMatchObject({
      operator: "notIn",
      left: { name: "region" },
    });
    expect(membership(catalog, "account.segment", ["SMB"], false)?.left.name).toBe(
      "account.segment",
    );
    expect(membership({ ...catalog, filters: [] }, "region", ["EMEA"], false)).toBeNull();
    expect(membership({ ...catalog, filters: [] }, "account.segment", ["SMB"], false)).toBeNull();
  });
});

describe("portable query fields", () => {
  it("keeps timezone and every having condition, with its measure, at the same grouping", () => {
    const base = {
      measures: ["revenue", "customers"],
      having: [
        { measure: "revenue", operator: "gt" as const, value: 10 },
        { measure: "customers", operator: "gte" as const, value: 20 },
      ],
      timezone: "Europe/Madrid",
    };
    // A helper selecting fewer measures still applies every condition, so it
    // keeps the same groups as the query it helps.
    expect(project(base, [], ["customers"])).toEqual({
      measures: ["customers", "revenue"],
      having: base.having,
      timezone: "Europe/Madrid",
    });
  });

  it("drops having when a helper query changes the grouping level", () => {
    const base = {
      dimensions: ["region"],
      measures: ["revenue"],
      having: [{ measure: "revenue", operator: "gt" as const, value: 10 }],
    };
    expect(project(base, ["region"], ["revenue"])).toHaveProperty("having", base.having);
    expect(project(base, [], ["revenue"])).not.toHaveProperty("having");
  });

  it("drops having when a helper steps the grain, which is another grouping", () => {
    const base = {
      dimensions: ["region"],
      measures: ["revenue"],
      by: "day" as const,
      having: [{ measure: "revenue", operator: "gt" as const, value: 10 }],
    };
    expect(project(base, ["period", "region"], ["revenue"])).toHaveProperty("having", base.having);
    const weekly = project(base, ["period", "region"], ["revenue"], { by: "week" });
    expect(weekly).toMatchObject({ by: "week", measures: ["revenue"] });
    expect(weekly).not.toHaveProperty("having");
  });

  it("never sends an empty having", () => {
    const base = { measures: ["revenue"], having: [] };
    expect(project(base, [], ["revenue"])).not.toHaveProperty("having");
  });

  it("says a stepped timeline leaves its conditions on measures out", async () => {
    const range = { from: "2023-01-01T00:00:00.000Z", to: "2026-01-01T00:00:00.000Z" };
    const { input, runner } = plan(
      {
        measures: ["revenue"],
        by: "day",
        having: [{ measure: "revenue", operator: "gt", value: 1_000 }],
      },
      { type: "line", x: "period" },
      { range },
    );
    const result = await runTile(input);
    expect(result.grain).toBe("week");
    expect(runner.queries.every((query) => query.having === undefined)).toBe(true);
    expect(sum(result.rows)).toBe(totalRevenue);
    expect(result.notes[0]).toBe(
      "By week: too many days to draw; conditions on measures apply only by day, so they're not applied.",
    );
  });

  it("says a pivot with stepped period columns leaves its conditions on measures out", async () => {
    const range = { from: "2023-01-01T00:00:00.000Z", to: "2026-01-01T00:00:00.000Z" };
    const { input, runner } = plan(
      {
        dimensions: ["region"],
        measures: ["revenue"],
        by: "day",
        having: [{ measure: "revenue", operator: "gt", value: 1_000 }],
      },
      { type: "pivot", x: "region", series: "period" },
      { range },
    );
    const result = await runTile(input);
    expect(result.grain).not.toBe("day");
    expect(runner.queries.every((query) => query.having === undefined)).toBe(true);
    expect(result.notes).toContain(
      `Columns by ${result.grain}: too many to show; conditions on measures apply only by day, so they're not applied.`,
    );
  });

  it("pages a pivot's rows by every condition the cells apply", async () => {
    // Customers have 6 or 7 orders each: 200 have 7.
    const having = [
      { measure: "orders", operator: "gte" as const, value: 7 },
      { measure: "revenue", operator: "gt" as const, value: 0 },
    ];
    const { input, runner } = plan(
      { dimensions: ["customer"], measures: ["revenue", "orders"], having },
      { type: "pivot", x: "customer" },
      { request: { page: { offset: 175, limit: 25 } } },
    );
    const result = await runTile(input);
    expect(result.rows).toHaveLength(25);
    expect(result.rows.every((row) => Number(row.orders) >= 7)).toBe(true);
    // The rows page applies the orders condition too, so it knows this is the last page.
    expect(result.page).toEqual({ offset: 175, limit: 25, hasMore: false });
    for (const query of runner.queries) {
      expect(query.having).toEqual(having);
      expect(query.measures).toEqual(expect.arrayContaining(["revenue", "orders"]));
    }
  });
});

describe("Core's analysis fields", () => {
  const recorded = () => {
    const queries: RuntimeQuery[] = [];
    const run: TilePlan["run"] = async (_dataset, query) => {
      queries.push(query);
      return {
        ok: true,
        rows: [
          { region: "EMEA", revenue: 30, revenue_share: 0.6 },
          { region: "AMER", revenue: 20, revenue_share: 0.4 },
        ],
        page: { limit: 10_000, offset: 0, hasMore: false },
      };
    };
    return { queries, run };
  };

  it("runs a tile with calculations as saved, in one query, never re-ranked", async () => {
    const query: AnalysisTile["query"] = {
      dimensions: ["region"],
      measures: ["revenue"],
      calculations: [{ name: "revenue_share", share: { measure: "revenue" } }],
    };
    const { input } = plan(query, { type: "bar", x: "region" });
    const { queries, run } = recorded();
    const result = await runTile({ ...input, run });
    expect(queries).toEqual([{ ...query, limit: 10_000 }]);
    expect(result.rows.map((row) => row.revenue_share)).toEqual([0.6, 0.4]);
  });

  it("runs limitBy and other as saved too, and sorts a table by a calculation's column", async () => {
    const limited: AnalysisTile["query"] = {
      dimensions: ["region", "plan"],
      measures: ["revenue"],
      orderBy: [
        { field: "region", direction: "asc" },
        { field: "revenue", direction: "desc" },
      ],
      limitBy: { n: 2, by: ["region"] },
      calculations: [{ name: "revenue_share", share: { measure: "revenue" } }],
    };
    const { input } = plan(limited, {
      type: "table",
      table: { sort: { field: "revenue_share", direction: "asc" } },
    });
    const { queries, run } = recorded();
    const result = await runTile({ ...input, run });
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatchObject({ limitBy: limited.limitBy, orderBy: limited.orderBy });
    expect(result.rows.map((row) => row.revenue_share)).toEqual([0.4, 0.6]);

    const other: AnalysisTile["query"] = {
      dimensions: ["region"],
      measures: ["revenue"],
      other: { dimension: "region", n: 1, measure: "revenue" },
    };
    const otherRun = recorded();
    await runTile({ ...plan(other, { type: "bar", x: "region" }).input, run: otherRun.run });
    expect(otherRun.queries).toEqual([{ ...other, limit: 10_000 }]);
  });

  it("keeps segments, the time key and fill on every query a timeline asks", async () => {
    const { input, runner } = plan(
      {
        dimensions: ["region"],
        measures: ["revenue"],
        by: "month",
        segments: ["enterprise"],
        timeKey: "day",
        fill: true,
      },
      { type: "line", x: "period", series: "region" },
    );
    await runTile(input);
    expect(runner.queries.length).toBeGreaterThan(1);
    for (const query of runner.queries) {
      expect(query.segments).toEqual(["enterprise"]);
      expect(query.timeKey).toBe("day");
      // Fill goes with the grain: the series ranking has none.
      expect(query.fill).toBe(query.by ? true : undefined);
    }
  });

  it("ANDs the dashboard's filters with a tile's or group through every helper query", async () => {
    const amerOrEmea = {
      kind: "logical" as const,
      operator: "or" as const,
      operands: ["AMER", "EMEA"].map((value) => ({
        kind: "comparison" as const,
        operator: "eq" as const,
        left: { kind: "reference" as const, name: "region" },
        right: { kind: "literal" as const, value },
      })),
    };
    const { input } = plan(
      {
        dimensions: ["customer"],
        measures: ["revenue"],
        // The tile's own group, then a dashboard filter after it, as `tileQuery` adds it.
        filters: [
          amerOrEmea,
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "plan" },
            right: { kind: "literal", value: "team" },
          },
        ],
      },
      { type: "bar", x: "customer" },
    );
    const result = await runTile(input);
    const expected = rows.filter(
      (row) => (row.region === "AMER" || row.region === "EMEA") && row.plan === "team",
    );
    // The top bars and the exact Other cover exactly the rows both hold for.
    expect(sum(result.rows)).toBe(sum(expected));
  });
});
