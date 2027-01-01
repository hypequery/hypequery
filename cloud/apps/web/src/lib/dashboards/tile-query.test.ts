import { compareSpan } from "@hypequery/embed/internal/dashboard-lib/compare-span";
import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { AnalysisDocument, AnalysisTile, QueryFilter } from "@/lib/analyses/document";
import {
  comparedChart,
  comparedQuery,
  comparesTotal,
  previousRange,
  withTileCompares,
  DASHBOARD_COMPARE_CALCULATION,
  notComparedReason,
  firstOperator,
  takesCompare,
  viewBody,
  periodDays,
  shiftRange,
  dateRangeDays,
  filterValuesQuery,
  lastQuarter,
  ownsDateFilter,
  resolveDateRange,
  tileQuery,
  filterKeyLabel,
  sharedFilterKey,
  sharedFilterNames,
  type DashboardDatasetFilters,
} from "./tile-query";
import { dashboardFilterCatalog, effectiveFilters } from "./filter-catalog";

const now = new Date("2026-10-27T15:30:00.000Z");
const tile: AnalysisTile = {
  id: "t1",
  title: "Revenue",
  dataset: "orders",
  query: {
    measures: ["revenue"],
    filters: [
      {
        kind: "comparison",
        operator: "eq",
        left: { kind: "reference", name: "status" },
        right: { kind: "literal", value: "paid" },
      },
    ],
  },
  chart: { type: "kpi", y: ["revenue"] },
};
const orders: DashboardDatasetFilters = {
  dataset: "orders",
  dateFilter: "createdAt",
  countMeasure: "orders",
  filters: [
    { name: "region", label: "Region", operators: ["eq", "in"], type: "string", field: "region" },
    { name: "channel", label: "Channel", operators: ["eq"], type: "string", field: null },
    {
      name: "createdAt",
      label: "Created",
      operators: ["gte", "lt"],
      type: "timestamp",
      field: "createdAt",
    },
  ],
};
const literal = (name: string, operator: string, value: unknown) => ({
  kind: "comparison",
  operator,
  left: { kind: "reference", name },
  right: { kind: "literal", value },
});

describe("a tile's query on a dashboard", () => {
  it("adds 'is set' and 'is not set' as comparisons without a value", () => {
    const { query } = tileQuery(
      tile,
      { filters: [{ filter: "region", operator: "isNotNull" }], dateRange: null },
      orders,
      now,
    );
    expect(query.filters!.at(-1)).toEqual({
      kind: "comparison",
      operator: "isNotNull",
      left: { kind: "reference", name: "region" },
    });
  });

  it("adds the shared filters its dataset declares and the date range, after its own", () => {
    const { query, appliesDate } = tileQuery(
      tile,
      {
        filters: [
          { filter: "region", operator: "in", value: ["EMEA", "AMER"] },
          { filter: "plan", operator: "eq", value: "pro" },
        ],
        dateRange: { preset: "last-7-days" },
      },
      orders,
      now,
    );
    expect(appliesDate).toBe(true);
    expect(query.measures).toEqual(["revenue"]);
    expect(query.filters).toEqual([
      tile.query.filters![0],
      literal("region", "in", {
        $hypequery: { type: "array", version: 1, values: ["EMEA", "AMER"] },
      }),
      literal("createdAt", "gte", "2026-10-21T00:00:00.000Z"),
      literal("createdAt", "lt", "2026-10-28T00:00:00.000Z"),
    ]);
  });

  it("runs as saved when its dataset declares none of them", () => {
    const result = tileQuery(
      tile,
      {
        filters: [{ filter: "channel", operator: "eq", value: "web" }],
        dateRange: { preset: "today" },
      },
      { dataset: "orders", dateFilter: null, countMeasure: null, filters: [] },
      now,
    );
    expect(result).toEqual({
      query: tile.query,
      appliesDate: false,
      dateOverridden: false,
      skipped: ["channel"],
      refused: [],
      overridden: [],
      ignored: [],
      applied: [],
      blockedBy: {},
      compared: null,
    });
    expect(tileQuery(tile, { filters: [] }, undefined, now).query).toBe(tile.query);
  });
});

describe("date ranges", () => {
  it.each([
    [{ preset: "today" } as const, "2026-10-27", "2026-10-28"],
    [{ preset: "last-30-days" } as const, "2026-09-28", "2026-10-28"],
    [{ preset: "month-to-date" } as const, "2026-10-01", "2026-10-28"],
    [{ preset: "quarter-to-date" } as const, "2026-10-01", "2026-10-28"],
    [{ preset: "year-to-date" } as const, "2026-01-01", "2026-10-28"],
    [{ preset: "last-12-months" } as const, "2025-10-28", "2026-10-28"],
    [{ preset: "last-90-days" } as const, "2026-07-30", "2026-10-28"],
    [{ from: "2026-02-01", to: "2026-02-28" }, "2026-02-01", "2026-03-01"],
  ])("resolves %j to whole UTC days, end exclusive", (range, from, to) => {
    expect(resolveDateRange(range, now)).toEqual({
      from: `${from}T00:00:00.000Z`,
      to: `${to}T00:00:00.000Z`,
    });
  });
});

describe("the date menu's ranges", () => {
  it("shows a preset as the days it covers, both inclusive", () => {
    expect(dateRangeDays({ preset: "last-7-days" }, now)).toEqual({
      from: "2026-10-21",
      to: "2026-10-27",
    });
    expect(dateRangeDays({ from: "2026-09-07", to: "2026-09-20" }, now)).toEqual({
      from: "2026-09-07",
      to: "2026-09-20",
    });
  });

  it("finds last quarter, across a year boundary too", () => {
    expect(lastQuarter(now)).toEqual({ from: "2026-07-01", to: "2026-09-30" });
    expect(lastQuarter(new Date("2026-02-10T00:00:00Z"))).toEqual({
      from: "2025-10-01",
      to: "2025-12-31",
    });
  });
});

describe("a filter's value list", () => {
  const view = {
    filters: [
      { filter: "region", operator: "eq" as const, value: "EMEA" },
      { filter: "channel", operator: "eq" as const, value: "web" },
    ],
    dateRange: { preset: "today" as const },
  };

  it("counts rows per value under the view's other filters, most first", () => {
    expect(filterValuesQuery("region", view, orders, now)).toEqual({
      dimensions: ["region"],
      measures: ["orders"],
      filters: [
        literal("channel", "eq", "web"),
        literal("createdAt", "gte", "2026-10-27T00:00:00.000Z"),
        literal("createdAt", "lt", "2026-10-28T00:00:00.000Z"),
      ],
      orderBy: [{ field: "orders", direction: "desc" }],
      limit: 100,
    });
  });

  it("lists values alphabetically without a count, and nothing for an ungroupable field", () => {
    const query = filterValuesQuery(
      "region",
      { filters: [] },
      { ...orders, countMeasure: null },
      now,
    );
    expect(query).toEqual({
      dimensions: ["region"],
      orderBy: [{ field: "region", direction: "asc" }],
      limit: 100,
    });
    expect(filterValuesQuery("channel", view, orders, now)).toBeNull();
  });

  it("searches the field on the server where its filter takes like, with wildcards escaped", () => {
    const searchable = {
      ...orders,
      filters: orders.filters.map((option) =>
        option.name === "region" ? { ...option, searchable: true } : option,
      ),
    };
    const query = filterValuesQuery("region", { filters: [] }, searchable, now, " 50%_off ");
    expect(query?.filters).toEqual([literal("region", "like", "%50\\%\\_off%")]);
    // Not searchable: the list filters what it loaded.
    expect(
      filterValuesQuery("region", { filters: [] }, orders, now, "EM")?.filters,
    ).toBeUndefined();
  });
});

describe("the filter catalog", () => {
  it("lists each queryable dataset's filters and the one that bounds its time field", () => {
    const deployment = {
      datasets: [
        {
          name: "orders",
          timeField: "createdAt",
          dimensions: [
            { name: "region", type: "string", label: "Sales region", groupable: true },
            { name: "updatedAt", type: "timestamp", groupable: false },
            { name: "createdAt", type: "timestamp", groupable: true },
          ],
          measures: [
            { name: "revenue", aggregation: "sum", filters: [] },
            { name: "paid_orders", aggregation: "count", filters: [{}] },
            { name: "orders", aggregation: "count", filters: [] },
          ],
          filters: [
            { name: "region", field: "region", operators: ["eq", "in", "like"] },
            { name: "updated", field: "updatedAt", operators: ["gte", "lt"] },
            { name: "created", field: "createdAt", operators: ["gte", "lt", "between"] },
          ],
          relationships: [{ name: "account", target: "accounts", queryable: true }],
        },
        {
          name: "accounts",
          dimensions: [
            { name: "segment", type: "string", label: "Account segment", filterable: true },
          ],
          measures: [],
          filters: [],
          relationships: [],
        },
      ],
    } as unknown as ProtocolDeploymentContract;
    expect(dashboardFilterCatalog(deployment, new Set(["orders", "accounts"]))[0]).toEqual({
      dataset: "orders",
      dateFilter: "created",
      // What spans a period of each time axis (`timeKey`), the time field's first.
      timeFilters: { createdAt: "created", updatedAt: "updated" },
      countMeasure: "orders",
      filters: [
        {
          name: "region",
          label: "Sales region",
          operators: ["eq", "in"],
          type: "string",
          field: "region",
          // It takes like, so its values are searched on the server.
          searchable: true,
        },
        {
          name: "updated",
          label: "updated",
          operators: ["gte", "lt"],
          type: "timestamp",
          field: null,
        },
        {
          name: "created",
          label: "created",
          operators: ["gte", "lt", "between"],
          type: "timestamp",
          field: "createdAt",
        },
        {
          name: "account.segment",
          // Joined, it reads with its relationship unless its label already says it.
          label: "Account segment",
          operators: ["eq", "neq", "in", "notIn"],
          type: "string",
          field: "account.segment",
          searchable: true,
        },
      ],
    });
    expect(
      dashboardFilterCatalog(deployment, new Set(["orders"]))[0]?.filters.map(
        (filter) => filter.name,
      ),
    ).toEqual(["region", "updated", "created"]);
  });

  it("never bounds the date range by a joined dataset's timestamp", () => {
    const deployment = {
      datasets: [
        {
          name: "order_items",
          dimensions: [{ name: "sku", type: "string", filterable: true, groupable: true }],
          measures: [],
          filters: [],
          relationships: [{ name: "product", target: "products", queryable: true }],
        },
        {
          name: "products",
          dimensions: [
            { name: "launchedAt", type: "timestamp", filterable: true, groupable: true },
          ],
          measures: [],
          filters: [],
          relationships: [],
        },
      ],
    } as unknown as ProtocolDeploymentContract;
    const [orderItems] = dashboardFilterCatalog(deployment, new Set(["order_items", "products"]));
    // The joined timestamp is offered as a bounded filter, but it isn't the dashboard's date.
    expect(
      orderItems?.filters.find((filter) => filter.name === "product.launchedAt")?.operators,
    ).toEqual(expect.arrayContaining(["gte", "lt"]));
    expect(orderItems?.dateFilter).toBeNull();
  });

  it("gives a dataset without a time field no date, whatever timestamps it has", () => {
    // Org units keep a version history: bounding by `valid_to` would count the
    // versions that ended in the range, not the units.
    const deployment = {
      datasets: [
        {
          name: "org_units",
          dimensions: [
            { name: "unit_id", type: "number", filterable: true, groupable: true },
            { name: "valid_to", type: "timestamp", filterable: true, groupable: true },
          ],
          measures: [],
          filters: [
            {
              name: "valid_to",
              field: "valid_to",
              operators: ["eq", "gt", "gte", "lt", "lte", "between", "isNull", "isNotNull"],
            },
          ],
          relationships: [],
        },
      ],
    } as unknown as ProtocolDeploymentContract;
    const [units] = dashboardFilterCatalog(deployment, new Set(["org_units"]));
    expect(units?.filters.map((filter) => filter.name)).toContain("valid_to");
    expect(units?.dateFilter).toBeNull();
  });
});

describe("zooming to dragged periods", () => {
  it("covers the last period to its end at its grain", () => {
    expect(periodDays("2026-01-01 00:00:00", "2026-04-01 00:00:00", "month")).toEqual({
      from: "2026-01-01",
      to: "2026-04-30",
    });
    expect(periodDays("2026-01-05", "2026-01-12", "week")).toEqual({
      from: "2026-01-05",
      to: "2026-01-18",
    });
    expect(periodDays("2025-01-01", "2026-01-01", "year")).toEqual({
      from: "2025-01-01",
      to: "2026-12-31",
    });
    expect(periodDays("2026-01-03", "2026-01-09", undefined)).toEqual({
      from: "2026-01-03",
      to: "2026-01-09",
    });
    expect(periodDays("north", "south", "day")).toBeNull();
  });
});

describe("effective filters", () => {
  it("add every filterable dimension without a declared filter", () => {
    const filters = effectiveFilters({
      name: "orders",
      dimensions: [
        { name: "region", type: "string", filterable: true, groupable: true },
        { name: "created_at", type: "timestamp", filterable: true, groupable: true },
        { name: "secret", type: "string", filterable: false, groupable: true },
      ],
      filters: [{ name: "region", field: "region", operators: ["eq"] }],
      measures: [],
      relationships: [],
    } as never);
    expect(filters.map((filter) => [filter.name, filter.operators.join()])).toEqual([
      ["region", "eq"],
      ["created_at", "eq,neq,gt,gte,lt,lte,in,notIn,between"],
    ]);
  });
});

describe("panning and zooming the date range", () => {
  const range = { from: "2026-03-01", to: "2026-03-10" };
  it("moves by its own length and grows or shrinks around its middle", () => {
    expect(shiftRange(range, now, "earlier")).toEqual({ from: "2026-02-19", to: "2026-02-28" });
    expect(shiftRange(range, now, "later")).toEqual({ from: "2026-03-11", to: "2026-03-20" });
    expect(shiftRange(range, now, "out")).toEqual({ from: "2026-02-24", to: "2026-03-15" });
    expect(shiftRange(range, now, "in")).toEqual({ from: "2026-03-03", to: "2026-03-08" });
    // A preset pans as the concrete days it covers.
    expect(shiftRange({ preset: "last-7-days" }, now, "earlier")).toEqual({
      from: "2026-10-14",
      to: "2026-10-20",
    });
  });
});

describe("how filters reach a chart", () => {
  const emea: AnalysisTile = {
    ...tile,
    query: {
      measures: ["revenue"],
      filters: [
        {
          kind: "comparison",
          operator: "eq",
          left: { kind: "reference", name: "region" },
          right: { kind: "literal", value: "EMEA" },
        },
      ],
    },
  };

  it("leaves out a dashboard filter on a field the chart already filters", () => {
    const plan = tileQuery(
      emea,
      { filters: [{ filter: "region", operator: "eq", value: "AMER" }], dateRange: null },
      orders,
      now,
    );
    expect(plan.overridden).toEqual(["region"]);
    expect(plan.query).toBe(emea.query);
  });

  it("names the dashboard filters a tile opts out of, and still applies the rest", () => {
    const plan = tileQuery(
      { ...tile, ignoreFilters: ["region"] },
      {
        filters: [{ filter: "region", operator: "eq", value: "AMER" }],
        dateRange: { preset: "today" },
      },
      orders,
      now,
    );
    expect(plan.ignored).toEqual(["region"]);
    expect(plan.appliesDate).toBe(true);
  });

  it("takes no dashboard filter, nor its date range, on a tile that ignores them all", () => {
    const plan = tileQuery(
      { ...tile, ignoreDashboardFilters: true },
      {
        filters: [
          { filter: "region", operator: "eq", value: "AMER" },
          { filter: "channel", operator: "eq", value: "web" },
        ],
        dateRange: { preset: "today" },
      },
      orders,
      now,
    );
    expect(plan.ignored).toEqual(["region", "channel"]);
    expect(plan.appliesDate).toBe(false);
    expect(plan.query.filters ?? []).toEqual(tile.query.filters ?? []);
  });

  const usOrMobile = {
    kind: "logical" as const,
    operator: "or" as const,
    operands: [
      {
        kind: "comparison" as const,
        operator: "eq" as const,
        left: { kind: "reference" as const, name: "channel" },
        right: { kind: "literal" as const, value: "web" },
      },
      {
        kind: "logical" as const,
        operator: "not" as const,
        operand: {
          kind: "comparison" as const,
          operator: "eq" as const,
          left: { kind: "reference" as const, name: "status" },
          right: { kind: "literal" as const, value: "refunded" },
        },
      },
    ],
  };
  const grouped: AnalysisTile = {
    ...tile,
    query: { measures: ["revenue"], filters: [usOrMobile] },
  };

  it("ANDs dashboard filters with a tile's own or/not group, leaving the group as it is", () => {
    const plan = tileQuery(
      grouped,
      {
        filters: [{ filter: "region", operator: "eq", value: "AMER" }],
        dateRange: { preset: "today" },
      },
      orders,
      now,
    );
    expect(plan.applied).toEqual(["region"]);
    // The group stays one entry, first; the view's filters follow it as entries of their own.
    expect(plan.query.filters?.[0]).toBe(usOrMobile);
    expect(
      plan.query.filters?.slice(1).map((filter) => "left" in filter && filter.left.name),
    ).toEqual(["region", "createdAt", "createdAt"]);
  });

  it("lets a tile's or/not group keep the fields it reads, as a plain filter does", () => {
    const plan = tileQuery(
      grouped,
      { filters: [{ filter: "channel", operator: "eq", value: "store" }], dateRange: null },
      orders,
      now,
    );
    expect(plan.overridden).toEqual(["channel"]);
    expect(plan.query).toBe(grouped.query);
  });
});

describe("a tile's own dates and the dashboard's date range", () => {
  const ownDates = (filter: Record<string, unknown>): AnalysisTile => ({
    ...tile,
    query: { measures: ["revenue"], by: "week", filters: [filter as never] },
  });
  const last90 = literal("createdAt", "inDateRange", "last 90 days");

  it("leaves the range out where the tile bounds the same date itself, relative or fixed", () => {
    const fixed = {
      kind: "logical",
      operator: "and",
      operands: [
        literal("createdAt", "gte", "2026-01-01"),
        literal("createdAt", "lt", "2026-02-01"),
      ],
    };
    for (const filter of [last90, fixed]) {
      const own = ownDates(filter);
      const plan = tileQuery(
        own,
        { filters: [], dateRange: { preset: "last-30-days" } },
        orders,
        now,
      );
      expect(plan.appliesDate).toBe(false);
      expect(plan.dateOverridden).toBe(true);
      // Sent as saved: the relative range stays relative, for Core to resolve.
      expect(plan.query).toBe(own.query);
      expect(ownsDateFilter(own, orders)).toBe(true);
    }
  });

  it("still bounds a tile whose own dates are on another time field", () => {
    const shipped = ownDates(literal("shippedAt", "inDateRange", "last 90 days"));
    const plan = tileQuery(
      shipped,
      { filters: [], dateRange: { preset: "last-7-days" } },
      orders,
      now,
    );
    expect(plan.appliesDate).toBe(true);
    expect(plan.dateOverridden).toBe(false);
    expect(plan.query.filters).toEqual([
      literal("shippedAt", "inDateRange", "last 90 days"),
      literal("createdAt", "gte", "2026-10-21T00:00:00.000Z"),
      literal("createdAt", "lt", "2026-10-28T00:00:00.000Z"),
    ]);
  });

  it("isn't overridden without a range, or when the tile ignores it", () => {
    const own = ownDates(last90);
    expect(tileQuery(own, { filters: [], dateRange: null }, orders, now).dateOverridden).toBe(
      false,
    );
    const ignoring = tileQuery(
      { ...own, ignoreDateRange: true },
      { filters: [], dateRange: { preset: "today" } },
      orders,
      now,
    );
    expect(ignoring).toMatchObject({ appliesDate: false, dateOverridden: false });
  });
});

describe("a tile's comparison", () => {
  const trend: AnalysisTile = {
    id: "t2",
    title: "Revenue by month",
    dataset: "orders",
    query: { measures: ["revenue", "orders"], by: "month" },
    chart: { type: "line", x: "period", y: ["revenue", "orders"] },
  };
  const region = { filter: "region", operator: "eq" as const, value: "EU" };
  const march = { from: "2026-03-01", to: "2026-03-31" };
  const view = { filters: [], dateRange: march };
  const comparing = (each: AnalysisTile, compare: "previous-period" | "previous-year") => ({
    ...each,
    compare,
  });

  it("adds a compare calculation for a tile over time, holding with the dashboard's filters", () => {
    const plan = tileQuery(
      comparing(trend, "previous-year"),
      { filters: [region], dateRange: march },
      orders,
      now,
    );
    expect(plan.compared).toBe("previous-year");
    expect(plan.query.calculations).toEqual([
      {
        name: DASHBOARD_COMPARE_CALCULATION,
        compare: { to: "previousYear", measures: ["revenue", "orders"] },
      },
    ]);
    expect(plan.applied).toEqual(["region"]);
    expect(plan.query.filters).toContainEqual(literal("region", "eq", "EU"));
  });

  it("keeps a comparison of the tile's own query as saved", () => {
    const own: AnalysisTile = {
      ...trend,
      query: {
        ...trend.query,
        calculations: [{ name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } }],
      },
    };
    const plan = tileQuery(comparing(own, "previous-year"), view, orders, now);
    expect(plan.compared).toBeNull();
    expect(plan.query.calculations).toEqual(own.query.calculations);
    expect(comparedQuery(own.query, "previous-year")).toBeNull();
    expect(takesCompare(own)).toBe(false);
  });

  it("compares only charts drawn along time as lines, areas or bars, and numbers", () => {
    const as = (chart: AnalysisTile["chart"]): AnalysisTile => ({ ...trend, chart });
    for (const type of ["line", "area", "bar"] as const) {
      const chart = { type, x: "period", y: ["revenue"] };
      expect(tileQuery(comparing(as(chart), "previous-period"), view, orders, now).compared).toBe(
        "previous-period",
      );
      expect(takesCompare(as(chart))).toBe(true);
    }
    const byRegion: AnalysisTile = {
      ...trend,
      query: { ...trend.query, dimensions: ["region"] },
      chart: { type: "bar", x: "region", series: "period", y: ["revenue"] },
    };
    for (const other of [
      as({ type: "table" }),
      as({ type: "pivot", x: "period" }),
      as({ type: "heatmap", x: "period" }),
      // Bars along a category, split by time: no earlier period to draw beside.
      byRegion,
    ]) {
      expect(tileQuery(comparing(other, "previous-period"), view, orders, now).compared).toBeNull();
      expect(takesCompare(other)).toBe(false);
    }
    // A number over the whole range compares with the range before, on the server.
    expect(comparesTotal(tile)).toBe(true);
    expect(takesCompare(tile)).toBe(true);
    expect(tileQuery(comparing(tile, "previous-period"), view, orders, now).compared).toBeNull();
  });

  it("leaves out a tile that ignores the date range", () => {
    const ignoring: AnalysisTile = { ...trend, ignoreDateRange: true };
    const plan = tileQuery(comparing(ignoring, "previous-year"), view, orders, now);
    expect(plan.compared).toBeNull();
    expect(plan.query).toBe(trend.query);
    expect(takesCompare(ignoring)).toBe(false);
    expect(comparesTotal({ ...tile, ignoreDateRange: true })).toBe(false);
  });

  it("compares only the measures the chart draws, and keeps the chart's own values", () => {
    const revenueOnly: AnalysisTile = {
      ...trend,
      chart: { type: "line", x: "period", y: ["revenue"] },
    };
    const plan = tileQuery(comparing(revenueOnly, "previous-period"), view, orders, now);
    expect(plan.query.calculations).toEqual([
      { name: "revenue_previous", shift: { measure: "revenue", amount: 1, unit: "month" } },
    ]);
    expect(comparedChart(revenueOnly.chart, plan.query, "previous-period")).toMatchObject({
      type: "line",
      compare: "previous-period",
      y: ["revenue", "revenue_previous"],
    });
  });

  it("leaves the saved query alone when off", () => {
    const off = tileQuery(trend, { filters: [], dateRange: null }, orders, now);
    expect(off.query).toBe(trend.query);
    expect(off.compared).toBeNull();
    expect(comparedQuery({ ...trend.query, transforms: [] }, "previous-year")).not.toBeNull();
    expect(
      comparedQuery(
        {
          ...trend.query,
          calculations: [
            { name: "revenue_previous", shift: { measure: "revenue", amount: 1, unit: "month" } },
          ],
        },
        "previous-year",
      ),
    ).toBeNull();
    // The saved tile is never changed.
    expect(trend.query).not.toHaveProperty("calculations");
  });

  it("draws each measure beside its earlier value", () => {
    const query = comparedQuery(trend.query, { amount: 1, unit: "month" })!;
    expect(comparedChart(trend.chart, query, "previous-period")).toMatchObject({
      type: "line",
      compare: "previous-period",
      y: ["revenue", "revenue_previous", "orders", "orders_previous"],
      previous: {
        revenue_previous: { of: "revenue", period: "previous month" },
        orders_previous: { of: "orders", period: "previous month" },
      },
    });
  });

  it("reads the previous period over the whole range before, not the day before", () => {
    const daily: AnalysisTile = {
      ...trend,
      query: { measures: ["revenue"], by: "day" },
      chart: { type: "line", x: "period", y: ["revenue"] },
      compare: "previous-period",
    };
    const plan = tileQuery(daily, view, orders, now);
    expect(plan.query.calculations).toEqual([
      { name: "revenue_previous", shift: { measure: "revenue", amount: 31, unit: "day" } },
    ]);
    expect(comparedChart(daily.chart, plan.query, "previous-period")).toMatchObject({
      compare: "previous-period",
      y: ["revenue", "revenue_previous"],
      previous: { revenue_previous: { of: "revenue", period: "31 days earlier" } },
    });
  });

  it("reads by a coarser grain over a range with too many periods to draw", () => {
    const daily: AnalysisTile = {
      ...trend,
      query: { measures: ["revenue"], by: "day" },
      chart: { type: "line", x: "period", y: ["revenue"] },
      compare: "previous-period",
    };
    const years = { filters: [], dateRange: { from: "2023-01-01", to: "2026-01-01" } };
    const plan = tileQuery(daily, years, orders, now);
    expect(plan.query).toMatchObject({
      by: "week",
      calculations: [{ name: "revenue_previous", shift: { amount: 157, unit: "week" } }],
    });
    // A condition on daily results holds only by day.
    const having = [{ measure: "revenue", operator: "gt" as const, value: 10 }];
    const kept = tileQuery(
      { ...daily, query: { ...daily.query, having } as AnalysisTile["query"] },
      years,
      orders,
      now,
    );
    expect(kept.query.by).toBe("day");
  });

  it("counts the range in the tile's own periods", () => {
    const over = (from: string, to: string, by: Parameters<typeof compareSpan>[1]) =>
      compareSpan(resolveDateRange({ from, to }, now), by);
    // January to March reads October to December.
    expect(over("2026-01-01", "2026-03-31", "month")).toEqual({ amount: 3, unit: "month" });
    // Two calendar months, though only 22 days.
    expect(over("2026-07-20", "2026-08-10", "month")).toEqual({ amount: 2, unit: "month" });
    // Weeks start on Sunday: 4 July 2026 is a Saturday.
    expect(over("2026-07-04", "2026-07-12", "week")).toEqual({ amount: 3, unit: "week" });
    expect(over("2025-11-01", "2026-02-28", "quarter")).toEqual({ amount: 2, unit: "quarter" });
    expect(over("2026-03-05", "2026-03-05", "day")).toEqual({ amount: 1, unit: "day" });
    expect(compareSpan(resolveDateRange({ preset: "last-24-hours" }, now), "hour")).toEqual({
      amount: 24,
      unit: "hour",
    });
    // Past what Core shifts by, in whole weeks.
    expect(over("2023-01-01", "2026-01-01", "day")).toEqual({ amount: 157, unit: "week" });
  });

  it("compares a chart with dates of its own over those", () => {
    const own: AnalysisTile = {
      ...trend,
      query: {
        ...trend.query,
        by: "day",
        filters: [literal(orders.dateFilter!, "inDateRange", "last 7 days") as QueryFilter],
      },
      compare: "previous-period",
    };
    const plan = tileQuery(own, { filters: [], dateRange: null }, orders, now);
    expect(plan.query.calculations?.[0]).toMatchObject({ shift: { amount: 7, unit: "day" } });
  });

  it("isn't compared without a date range, and says to set one", () => {
    const open = { filters: [], dateRange: null };
    for (const compare of ["previous-period", "previous-year"] as const) {
      const compared = comparing(trend, compare);
      const plan = tileQuery(compared, open, orders, now);
      expect(plan.query).toBe(trend.query);
      expect(notComparedReason(compared, open, plan)).toBe("set a date range to compare");
    }
    expect(notComparedReason(trend, open, tileQuery(trend, open, orders, now))).toBeNull();
  });

  it("isn't sent with a tile request: the tile carries it", () => {
    expect(viewBody({ filters: [region] })).toEqual({ filters: [region], dateRange: null });
  });

  it("moves an old dashboard's default comparison onto the tiles that take it", () => {
    const own = { ...trend, id: "own", compare: "previous-period" as const };
    const table: AnalysisTile = { ...trend, id: "table", chart: { type: "table" } };
    const migrated = withTileCompares({
      title: "Old",
      filters: [],
      tiles: [trend, own, table, tile],
      compare: "previous-year",
    } as unknown as AnalysisDocument);
    expect(migrated).not.toHaveProperty("compare");
    expect(migrated.tiles.map((each) => each.compare)).toEqual([
      "previous-year",
      "previous-period",
      undefined,
      "previous-year",
    ]);
  });

  it("finds the range before a date range, or the same days a year earlier", () => {
    const range = { from: "2026-03-01", to: "2026-03-31" };
    expect(previousRange(range, now, "previous-period")).toEqual({
      from: "2026-01-29",
      to: "2026-02-28",
    });
    expect(previousRange(range, now, "previous-year")).toEqual({
      from: "2025-03-01",
      to: "2025-03-31",
    });
  });
});

describe("a shared filter its dataset can't compare that way", () => {
  it("is left out with a reason, not sent for the query to fail on", () => {
    const plan = tileQuery(
      tile,
      { filters: [{ filter: "channel", operator: "in", value: ["web", "app"] }] },
      orders,
      now,
    );
    expect(plan.refused).toEqual(["channel"]);
    expect(plan.applied).toEqual([]);
    expect(plan.query.filters).toHaveLength(1);
  });

  it("still applies an operator the dataset lists", () => {
    const plan = tileQuery(
      tile,
      { filters: [{ filter: "channel", operator: "eq", value: "web" }] },
      orders,
      now,
    );
    expect(plan.refused).toEqual([]);
    expect(plan.applied).toEqual(["channel"]);
  });
});

describe("a new chip's condition", () => {
  it("starts at is, then the first the filter declares", () => {
    expect(firstOperator(["neq", "in", "eq"])).toBe("eq");
    expect(firstOperator(["notIn", "in"])).toBe("in");
    expect(firstOperator(["gt", "between"])).toBe("gt");
  });
});

describe("an any-of group on the filter bar", () => {
  const regionOrChannel = {
    any: [
      { filter: "region", operator: "eq" as const, value: "EMEA" },
      { filter: "channel", operator: "eq" as const, value: "web" },
    ],
  };
  const view = { filters: [regionOrChannel], dateRange: null };

  it("reaches a tile whose dataset takes every condition, as one or", () => {
    const plan = tileQuery(tile, view, orders, now);
    expect(plan.applied).toEqual(["region or channel"]);
    expect(plan.query.filters?.at(-1)).toEqual({
      kind: "logical",
      operator: "or",
      operands: [literal("region", "eq", "EMEA"), literal("channel", "eq", "web")],
    });
  });

  it("is skipped whole where one condition doesn't apply, naming it", () => {
    const sessions: DashboardDatasetFilters = {
      ...orders,
      dataset: "sessions",
      filters: orders.filters.filter((filter) => filter.name !== "channel"),
    };
    const plan = tileQuery({ ...tile, dataset: "sessions" }, view, sessions, now);
    expect(plan.applied).toEqual([]);
    expect(plan.skipped).toEqual(["region or channel"]);
    expect(plan.blockedBy).toEqual({ "region or channel": ["channel"] });
    expect(plan.query).toBe(tile.query);
  });

  it("is left out whole where the tile ignores one of its filters, or its chart filters one", () => {
    expect(tileQuery({ ...tile, ignoreFilters: ["channel"] }, view, orders, now).ignored).toEqual([
      "region or channel",
    ]);
    const regional: AnalysisTile = {
      ...tile,
      query: { measures: ["revenue"], filters: [literal("region", "eq", "AMER") as never] },
    };
    const plan = tileQuery(regional, view, orders, now);
    expect(plan.overridden).toEqual(["region or channel"]);
    expect(plan.blockedBy).toEqual({ "region or channel": ["region"] });
  });

  it("is refused whole when one condition's operator isn't taken", () => {
    const plan = tileQuery(
      tile,
      {
        filters: [
          {
            any: [
              { filter: "region", operator: "eq", value: "EMEA" },
              { filter: "channel", operator: "in", value: ["web", "store"] },
            ],
          },
        ],
        dateRange: null,
      },
      orders,
      now,
    );
    expect(plan.refused).toEqual(["region or channel"]);
  });

  it("runs a group of one as its condition", () => {
    const plan = tileQuery(
      tile,
      { filters: [{ any: [{ filter: "region", operator: "eq", value: "EMEA" }] }] },
      orders,
      now,
    );
    expect(plan.query.filters?.at(-1)).toEqual(literal("region", "eq", "EMEA"));
  });

  it("is left out of the value list of any filter it reads", () => {
    expect(
      filterValuesQuery(
        "region",
        { filters: [regionOrChannel, { filter: "channel", operator: "eq", value: "store" }] },
        orders,
        now,
      )?.filters,
    ).toEqual([literal("channel", "eq", "store")]);
  });

  it("reads back as words and names", () => {
    expect(sharedFilterKey(regionOrChannel)).toBe("region or channel");
    expect(filterKeyLabel("region or channel", (name) => name.toUpperCase())).toBe(
      "REGION or CHANNEL",
    );
    expect(sharedFilterNames([regionOrChannel, { filter: "region", operator: "isNull" }])).toEqual([
      "region",
      "channel",
    ]);
  });
});
