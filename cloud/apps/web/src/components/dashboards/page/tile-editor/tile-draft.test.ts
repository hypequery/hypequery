import { describe, expect, it } from "vitest";
import type { AnalysisDocument, AnalysisTile } from "@/lib/analyses/document";
import { applyAnalysisOperations } from "@/lib/analyses/operations";
import type { DashboardDatasetFields } from "@/lib/dashboards/field-catalog";
import {
  buildTile,
  chartChoices,
  draftOf,
  draftQuery,
  filteredName,
  measureColumns,
  missingFields,
  newCalculation,
  newHaving,
  newTopPerGroup,
  newTopValues,
  otherBlocked,
  topPerGroupBlocked,
  topPerGroupOf,
  topValuesBlocked,
  topValuesOf,
  withOperator,
  withTopPerGroup,
  withTopValues,
  withoutMadeLabels,
  type TileDraft,
} from "@hypequery/embed/internal/dashboard";

const orders: DashboardDatasetFields = {
  dataset: "orders",
  label: "orders",
  measures: [
    { name: "revenue", label: "Revenue" },
    { name: "orders", label: "Orders" },
  ],
  dimensions: [
    { name: "region", label: "Region", type: "string", joined: false },
    { name: "customer.segment", label: "Segment (customer)", type: "string", joined: true },
  ],
  filters: ["region"],
  timeField: true,
};

const blank: AnalysisDocument = { version: 1, title: "x", tiles: [], filters: [] };
const withoutId = (tile: AnalysisTile) =>
  Object.fromEntries(Object.entries(tile).filter(([key]) => key !== "id"));

describe("the tile editor's draft", () => {
  it("builds the same tile chat builds for the same query and chart type", () => {
    const draft = {
      ...draftOf(undefined, "orders"),
      title: "Revenue by region",
      measures: ["revenue"],
      dimensions: ["region", "customer.segment"],
      orderBy: [{ field: "revenue", direction: "desc" as const }],
      limit: 20,
      chartType: "bar" as const,
    };
    const tile = buildTile(draft, orders);
    const chat = applyAnalysisOperations(blank, [
      {
        op: "add_tile",
        tile: {
          title: "Revenue by region",
          dataset: "orders",
          query: tile.query,
          chart: { type: "bar" },
        },
      },
    ]);
    expect(chat.ok && withoutId(chat.document.tiles[0]!)).toEqual(tile);
  });

  it("edits a tile as update_tile does, keeping its format", () => {
    const initial: AnalysisTile = {
      id: "t1",
      title: "Revenue",
      dataset: "orders",
      query: { measures: ["revenue"] },
      chart: { type: "kpi", y: ["revenue"], format: { kind: "currency", currency: "USD" } },
    };
    const draft = { ...draftOf(initial, "orders"), by: "month" as const, chartType: null };
    const edited = buildTile(draft, orders);
    const chat = applyAnalysisOperations({ ...blank, tiles: [initial] }, [
      { op: "update_tile", tileId: "t1", query: { measures: ["revenue"], by: "month" } },
    ]);
    expect(chat.ok && withoutId(chat.document.tiles[0]!)).toEqual(edited);
    expect(edited.chart).toMatchObject({ type: "line", x: "period" });
  });

  it("keeps a tile's having and timezone, dropping conditions on a measure no longer picked", () => {
    const initial: AnalysisTile = {
      id: "t1",
      title: "Revenue and orders by region",
      dataset: "orders",
      query: {
        measures: ["revenue", "orders"],
        dimensions: ["region"],
        having: [
          { measure: "revenue", operator: "gt", value: 1000 },
          { measure: "orders", operator: "between", value: [5, 50] },
        ],
        by: "week",
        timezone: "Europe/Madrid",
      },
      chart: { type: "table" },
    };
    const kept = buildTile(draftOf(initial, "orders"), orders);
    expect(kept.query).toEqual(initial.query);

    const fewer = buildTile({ ...draftOf(initial, "orders"), measures: ["revenue"] }, orders);
    expect(fewer.query.having).toEqual([{ measure: "revenue", operator: "gt", value: 1000 }]);
    expect(fewer.query.timezone).toBe("Europe/Madrid");

    const other = draftQuery({ ...draftOf(initial, "orders"), measures: ["orders"] });
    expect(other.having).toEqual([{ measure: "orders", operator: "between", value: [5, 50] }]);
    const dimensionsOnly = draftQuery({ ...draftOf(initial, "orders"), measures: [] });
    expect(dimensionsOnly).not.toHaveProperty("having");
  });

  it("offers every chart type the query's shape can draw", () => {
    expect(chartChoices({})).toEqual([]);
    expect(chartChoices({ measures: ["revenue"] })).toEqual(["kpi", "table"]);
    expect(chartChoices({ measures: ["revenue"], by: "month" })).toEqual([
      "line",
      "area",
      "bar",
      "pie",
      "donut",
      "funnel",
      "pivot",
      "table",
    ]);
    expect(
      chartChoices({ measures: ["revenue"], dimensions: ["region", "customer.segment"] }),
    ).toEqual(["line", "area", "bar", "stacked-bar", "heatmap", "pivot", "table"]);
  });

  it("keeps the tile's look, filters and dashboard-filter scope through an edit", () => {
    const initial: AnalysisTile = {
      id: "t1",
      title: "Revenue by region",
      dataset: "orders",
      query: { measures: ["revenue"], dimensions: ["region"] },
      chart: {
        type: "bar",
        x: "region",
        y: ["revenue"],
        labels: { revenue: "Sales" },
        display: { legend: "top", dataLabels: true },
      },
      ignoreFilters: ["region"],
    };
    const draft = { ...draftOf(initial, "orders"), chartType: "pie" as const };
    const tile = buildTile(draft, orders);
    expect(tile.chart).toMatchObject({
      type: "pie",
      x: "region",
      labels: { revenue: "Sales" },
      display: { legend: "top", dataLabels: true },
    });
    expect(tile.ignoreFilters).toEqual(["region"]);
  });

  it("keeps the tile's result transforms through an edit", () => {
    const transforms: NonNullable<AnalysisTile["query"]["transforms"]> = [
      { op: "derive", name: "per_order", operator: "divide", left: "revenue", right: "orders" },
      {
        op: "topN",
        partitionBy: [],
        orderBy: "per_order",
        direction: "desc",
        limit: 5,
        rankAs: "rank",
      },
    ];
    const initial: AnalysisTile = {
      id: "t1",
      title: "Revenue per order by region",
      dataset: "orders",
      query: { measures: ["revenue", "orders"], dimensions: ["region"], transforms },
      chart: { type: "table" },
    };
    const draft = { ...draftOf(initial, "orders"), title: "Top regions" };
    expect(buildTile(draft, orders).query.transforms).toEqual(transforms);
    expect(draftQuery(draftOf(undefined, "orders"))).not.toHaveProperty("transforms");
  });

  it("keeps Core calculations, limitBy, other, segments, the time key, fill and or groups", () => {
    const query: AnalysisTile["query"] = {
      dimensions: ["region"],
      measures: ["revenue"],
      by: "month",
      timeKey: "shipped_at",
      fill: true,
      segments: ["enterprise"],
      filters: [
        {
          kind: "logical",
          operator: "not",
          operand: {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "region" },
            right: { kind: "literal", value: "EMEA" },
          },
        },
      ],
      calculations: [{ name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } }],
      having: [{ measure: "revenue_change_pct", operator: "gt", value: 0 }],
      orderBy: [{ field: "revenue_change_pct", direction: "desc" }],
      limitBy: { n: 3, by: ["period"] },
    };
    const initial: AnalysisTile = {
      id: "t1",
      title: "Growth",
      dataset: "orders",
      query,
      chart: { type: "table" },
    };
    const built = buildTile({ ...draftOf(initial, "orders"), title: "Fastest growing" }, orders);
    // Sorts and conditions on a calculation's columns stay with it.
    expect(built.query).toEqual(query);
    // A field an or group reads is named when the catalog lacks it, as a plain filter's is.
    const segments = [{ name: "enterprise", label: "Enterprise" }];
    expect(missingFields(draftOf(initial, "orders"), { ...orders, filters: [], segments })).toEqual(
      ["region"],
    );
  });

  it("prunes kept calculations to what is still picked, so the save isn't refused", () => {
    const initial: AnalysisTile = {
      id: "t1",
      title: "Growth",
      dataset: "orders",
      query: {
        dimensions: ["region"],
        measures: ["revenue", "orders"],
        by: "month",
        calculations: [
          {
            name: "mom",
            compare: { to: "previousPeriod", measures: ["revenue", "orders"] },
          },
          { name: "aov", formula: { op: "divide", args: ["revenue", "orders"] } },
          { name: "aov_rank", rank: { measure: "aov", within: ["region", "period"] } },
          { name: "revenue_share", share: { measure: "revenue", of: ["period"] } },
          { name: "trailing", window: { measure: "revenue", cumulative: true } },
        ],
        orderBy: [{ field: "orders_change_pct", direction: "desc" }],
        limitBy: { n: 3, by: ["period"] },
        other: { dimension: "region", n: 5, measure: "revenue" },
      },
      chart: { type: "table" },
    };
    const draft = draftOf(initial, "orders");
    // Orders taken away: its compare column goes, and the sort on it, and with it Top N
    // per group. The ratio reading it stays: a ratio is a measure of its own, and
    // Orders stays selected only to feed it, so the rank reading the ratio stays too.
    expect(draftQuery({ ...draft, measures: ["revenue"] })).toEqual({
      dimensions: ["region"],
      measures: ["revenue", "orders"],
      by: "month",
      calculations: [
        { name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } },
        { name: "aov", formula: { op: "divide", args: ["revenue", "orders"] } },
        { name: "aov_rank", rank: { measure: "aov", within: ["region", "period"] } },
        { name: "revenue_share", share: { measure: "revenue", of: ["period"] } },
        { name: "trailing", window: { measure: "revenue", cumulative: true } },
      ],
      other: { dimension: "region", n: 5, measure: "revenue" },
    });
    // The grain cleared: compare and window need it; rank and share lose `period`.
    expect(draftQuery({ ...draft, by: null, dimensions: [] }).calculations).toEqual([
      { name: "aov", formula: { op: "divide", args: ["revenue", "orders"] } },
      { name: "aov_rank", rank: { measure: "aov", within: [] } },
      { name: "revenue_share", share: { measure: "revenue", of: [] } },
    ]);
    expect(draftQuery({ ...draft, by: null, dimensions: [] })).not.toHaveProperty("other");
    // Unchanged, all of it stays.
    expect(draftQuery(draft)).toEqual(initial.query);
  });

  it("drops a sort on a field no longer picked and names fields the catalog lacks", () => {
    const draft = {
      ...draftOf(undefined, "orders"),
      measures: ["revenue", "margin"],
      orderBy: [{ field: "region", direction: "asc" as const }],
    };
    expect(draftQuery(draft)).toEqual({ measures: ["revenue", "margin"] });
    expect(missingFields(draft, orders)).toEqual(["margin"]);
    expect(missingFields({ ...draft, by: "day" }, { ...orders, timeField: false })).toEqual([
      "margin",
      "period",
    ]);
  });

  describe("a measure with its own filter", () => {
    const regionIs = (value: string) =>
      ({
        kind: "comparison",
        operator: "eq",
        left: { kind: "reference", name: "region" },
        right: { kind: "literal", value },
      }) as const;
    const tile: AnalysisTile = {
      id: "t1",
      title: "Revenue",
      dataset: "orders",
      query: {
        dimensions: ["customer.segment"],
        measures: ["revenue"],
        calculations: [
          { name: "revenue_where_1", filter: { measure: "revenue", where: [regionIs("EMEA")] } },
          { name: "emea_share", share: { measure: "revenue_where_1" } },
        ],
      },
      chart: { type: "bar" },
    };

    it("opens as a filtered measure, and saves back unchanged", () => {
      const draft = draftOf(tile, "orders");
      expect(draft.filtered).toEqual([
        { name: "revenue_where_1", measure: "revenue", where: [regionIs("EMEA")] },
      ]);
      expect(draftQuery(draft)).toEqual(tile.query);
    });

    it("is the plain measure until it has a condition, so the chart doesn't jump", () => {
      const draft = {
        ...draftOf(undefined, "orders"),
        dimensions: ["region"],
        filtered: [{ name: "orders_where_1", measure: "orders", where: [] }],
      };
      expect(draftQuery(draft)).toEqual({ dimensions: ["region"], measures: ["orders"] });
    });

    it("draws beside the same measure unfiltered, labelled with its condition", () => {
      const draft = {
        ...draftOf(undefined, "orders"),
        dimensions: ["customer.segment"],
        measures: ["revenue"],
        filtered: [{ name: "revenue_where_1", measure: "revenue", where: [regionIs("EMEA")] }],
        orderBy: [{ field: "revenue_where_1", direction: "desc" as const }],
      };
      const built = buildTile(draft, orders, (name) => (name === "region" ? "Sales region" : name));
      expect(built.query).toEqual({
        dimensions: ["customer.segment"],
        measures: ["revenue"],
        calculations: [
          { name: "revenue_where_1", filter: { measure: "revenue", where: [regionIs("EMEA")] } },
        ],
        // A sort on the filtered measure stays.
        orderBy: [{ field: "revenue_where_1", direction: "desc" }],
      });
      expect(built.chart.y).toEqual(["revenue", "revenue_where_1"]);
      expect(built.chart.labels?.revenue_where_1).toBe("Revenue (Region is “EMEA”)");
      expect(built.title).toBe("Revenue, Revenue (Region is “EMEA”) by Segment (customer)");
    });

    it("relabels when its condition changes, but keeps a name the user gave it", () => {
      const label = (name: string) =>
        ({ revenue: "Revenue", region: "Region" })[name as "revenue"] ?? name;
      const saved = {
        ...draftOf(tile, "orders"),
        chart: { labels: { revenue_where_1: "Revenue (Region is “EMEA”)", revenue: "Sales" } },
      };
      expect(withoutMadeLabels(saved, label).chart).toEqual({ labels: { revenue: "Sales" } });
      const renamed = { ...saved, chart: { labels: { revenue_where_1: "EMEA revenue" } } };
      expect(withoutMadeLabels(renamed, label).chart).toEqual(renamed.chart);
    });

    it("alone, still selects its measure, which isn't drawn or picked", () => {
      const draft = {
        ...draftOf(undefined, "orders"),
        filtered: [{ name: "revenue_where_1", measure: "revenue", where: [regionIs("EMEA")] }],
      };
      const built = buildTile(draft, orders);
      // No measure at all is refused without a group, and read as every measure with one.
      expect(built.query).toEqual({
        measures: ["revenue"],
        calculations: [
          { name: "revenue_where_1", filter: { measure: "revenue", where: [regionIs("EMEA")] } },
        ],
      });
      expect(built.chart.y).toEqual(["revenue_where_1"]);
      const reopened = draftOf({ id: "t2", ...built }, "orders");
      expect(reopened.measures).toEqual([]);
      expect(draftQuery(reopened)).toEqual(built.query);
      // Picking the measure as well draws it, and it opens picked.
      const both = buildTile({ ...reopened, measures: ["revenue"] }, orders);
      expect(both.chart.y).toEqual(["revenue", "revenue_where_1"]);
      expect(draftOf({ id: "t3", ...both }, "orders").measures).toEqual(["revenue"]);
    });

    it("names a fresh column no field or other column has", () => {
      expect(filteredName("revenue", ["revenue", "revenue_where_1"])).toBe("revenue_where_2");
      expect(filteredName("customer.ltv", [])).toBe("customer_ltv_where_1");
    });

    it("names its measure and filter when the catalog lacks them", () => {
      const draft = {
        ...draftOf(undefined, "orders"),
        filtered: [{ name: "margin_where_1", measure: "margin", where: [regionIs("EMEA")] }],
      };
      expect(missingFields(draft, { ...orders, filters: [] })).toEqual(["margin", "region"]);
    });
  });

  describe("calculations", () => {
    const label = (name: string) =>
      ({ revenue: "Revenue", orders: "Orders", region: "Region" })[name as "revenue"] ?? name;
    const emea = {
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "region" },
      right: { kind: "literal", value: "EMEA" },
    } as const;
    const every: AnalysisTile = {
      id: "t1",
      title: "Revenue",
      dataset: "orders",
      query: {
        dimensions: ["region"],
        measures: ["revenue", "orders"],
        by: "month",
        calculations: [
          { name: "revenue_where_1", filter: { measure: "revenue", where: [emea] } },
          {
            name: "revenue_trailing",
            window: { measure: "revenue", trailing: { amount: 3, unit: "month" } },
          },
          { name: "revenue_ytd", window: { measure: "revenue", toDate: "year" } },
          { name: "emea_total", window: { measure: "revenue_where_1", cumulative: true } },
          { name: "revenue_prior", shift: { measure: "revenue", amount: 12, unit: "month" } },
          { name: "mom", compare: { to: "previousPeriod", measures: ["orders"] } },
          { name: "revenue_share", share: { measure: "revenue", of: ["period"] } },
          { name: "aov", formula: { op: "divide", args: ["revenue", "orders"] } },
          { name: "aov_rank", rank: { measure: "aov", within: ["period"], direction: "asc" } },
          { name: "rounded", formula: { op: "round", args: ["aov", 2] } },
        ],
        orderBy: [{ field: "aov", direction: "desc" }],
      },
      chart: { type: "table" },
    };

    it("opens every kind for editing, and saves an unchanged tile back exactly", () => {
      const draft = draftOf(every, "orders");
      expect(draft.calculations).toEqual(every.query.calculations!.slice(1));
      expect(draft.limitBy).toBeNull();
      expect(draftQuery(draft)).toEqual(every.query);
      expect(draftQuery(draftOf({ ...every, query: { measures: ["revenue"] } }, "orders"))).toEqual(
        { measures: ["revenue"] },
      );
    });

    it("saves an added calculation as chat writes it, sortable and drawn with its label", () => {
      const base = {
        ...draftOf(undefined, "orders"),
        measures: ["revenue", "orders"],
        by: "day" as const,
        chartType: "line" as const,
      };
      const trailing = newCalculation("trailing", {
        inputs: ["revenue", "orders"],
        by: "day",
        calculations: [],
        taken: ["revenue", "orders"],
      })!;
      const ratio = newCalculation("ratio", {
        inputs: ["revenue", "orders"],
        by: "day",
        calculations: [trailing],
        taken: ["revenue", "orders"],
      })!;
      const draft = {
        ...base,
        calculations: [trailing, ratio],
        orderBy: [{ field: "revenue_trailing", direction: "desc" as const }],
      };
      expect(measureColumns(draft)).toEqual([
        "revenue",
        "orders",
        "revenue_trailing",
        "revenue_vs_orders",
      ]);
      const built = buildTile(draft, orders);
      expect(built.query).toEqual({
        measures: ["revenue", "orders"],
        orderBy: [{ field: "revenue_trailing", direction: "desc" }],
        by: "day",
        calculations: [
          {
            name: "revenue_trailing",
            window: { measure: "revenue", trailing: { amount: 7, unit: "day" } },
          },
          { name: "revenue_vs_orders", formula: { op: "divide", args: ["revenue", "orders"] } },
        ],
      });
      // Revenue shows as its rolling window, in its place; the ratio is drawn after.
      expect(built.chart.y).toEqual(["revenue_trailing", "orders", "revenue_vs_orders"]);
      expect(built.chart.labels).toMatchObject({
        revenue_trailing: "Revenue (7-day rolling)",
        revenue_vs_orders: "Revenue / Orders",
      });
      // Chat saves the same query as the same tile, which the document takes.
      const chat = applyAnalysisOperations(blank, [
        { op: "add_tile", tile: { ...built, chart: { type: "line" } } },
      ]);
      expect(chat.ok && chat.document.tiles[0]!.query).toEqual(built.query);
    });

    it("keeps a calculation that needs a grain while there is none, and saves it with one", () => {
      const draft = { ...draftOf(every, "orders"), dimensions: [] };
      const cleared = draftQuery({ ...draft, by: null });
      expect(cleared.calculations?.map((entry) => entry.name)).toEqual([
        "revenue_where_1",
        "revenue_share",
        "aov",
        "aov_rank",
        "rounded",
      ]);
      expect(draftQuery({ ...draft, by: "month" }).calculations).toHaveLength(10);
    });

    it("drops a calculation on a filtered measure left without a condition", () => {
      const draft = draftOf(every, "orders");
      const plain = {
        ...draft,
        filtered: draft.filtered.map((entry) => ({ ...entry, where: [] })),
      };
      expect(draftQuery(plain).calculations?.map((entry) => entry.name)).not.toContain(
        "emea_total",
      );
    });

    it("relabels a changed calculation, keeping a label the user typed", () => {
      // The editor saves labels made from the model's; chat, the fields' bare names.
      // Both are the editor's to remake; the one the user typed stays.
      expect(buildTile(draftOf(every, "orders"), orders).chart.labels).toMatchObject({
        revenue_prior: "Revenue (previous year)",
      });
      const chart = {
        type: "table" as const,
        labels: {
          revenue_prior: "revenue (previous year)",
          revenue_trailing: "Revenue (3-month rolling)",
          aov: "AOV",
        },
      };
      const opened = withoutMadeLabels(draftOf({ ...every, chart }, "orders"), label);
      expect(opened.chart.labels).toEqual({ aov: "AOV" });
      const shifted = {
        ...opened,
        calculations: opened.calculations.map((entry) =>
          entry.name === "revenue_prior"
            ? { name: entry.name, shift: { measure: "revenue", amount: 2, unit: "month" as const } }
            : entry,
        ),
      };
      expect(buildTile(shifted, orders).chart.labels).toMatchObject({
        revenue_prior: "Revenue (2 months earlier)",
        aov: "AOV",
        emea_total: "Revenue (Region is “EMEA”) (running total)",
      });
    });

    it("names a measure a calculation reads that the catalog lacks", () => {
      const draft = {
        ...draftOf(undefined, "orders"),
        measures: ["revenue"],
        by: "month" as const,
        calculations: [
          { name: "margin_prior", shift: { measure: "margin", amount: 1, unit: "month" as const } },
        ],
      };
      expect(missingFields(draft, orders)).toEqual(["margin"]);
    });
  });

  describe("Top N, conditions on results, segments and time options", () => {
    const accounts: DashboardDatasetFields = {
      dataset: "accounts",
      label: "accounts",
      measures: [
        { name: "accounts", label: "Accounts" },
        { name: "revenue", label: "Revenue" },
        { name: "seat_count", label: "Seat count", aggregation: "argMax" },
        {
          name: "seat_count_7d",
          label: "Seat count (7 days)",
          kind: "window",
          aggregation: "argMax",
        },
      ],
      dimensions: [
        { name: "country", label: "Country", type: "string", joined: false },
        { name: "plan", label: "Plan", type: "string", joined: false },
        { name: "seats", label: "Seats", type: "number", joined: false },
        { name: "owner.team", label: "Team (owner)", type: "string", joined: true },
      ],
      filters: ["country"],
      timeField: true,
      segments: [{ name: "enterprise", label: "Enterprise" }],
      timeKeys: [
        { name: "created_at", label: "Created" },
        { name: "renewed_at", label: "Renewed" },
      ],
    };
    const base = (patch: Partial<TileDraft>): TileDraft => ({
      ...draftOf(undefined, "accounts"),
      ...patch,
    });
    const patched = (draft: TileDraft, patch: Partial<TileDraft>): TileDraft => ({
      ...draft,
      ...patch,
    });
    /** Saves the draft as chat's add_tile would, then reopens it. */
    function roundTrip(draft: TileDraft) {
      const tile = buildTile(draft, accounts);
      const chat = applyAnalysisOperations(blank, [{ op: "add_tile", tile }]);
      expect(chat.ok).toBe(true);
      const saved = chat.ok ? chat.document.tiles[0]! : (undefined as never);
      expect(saved.query).toEqual(tile.query);
      const reopened = draftOf(saved, "accounts");
      expect(draftQuery(reopened)).toEqual(saved.query);
      return { query: saved.query, reopened };
    }

    it("builds top 3 countries per month as chat writes it, and reopens it", () => {
      const draft = base({ measures: ["accounts"], dimensions: ["country"], by: "month" });
      expect(topPerGroupBlocked(draft)).toBeNull();
      const top = newTopPerGroup(draft)!;
      expect(top).toEqual({ n: 3, by: ["period"], field: "accounts", direction: "desc" });
      const { query, reopened } = roundTrip(patched(draft, withTopPerGroup(draft, top)));
      // The groups in order, then the ranking: as query-patterns' "top N per group".
      expect(query).toEqual({
        dimensions: ["country"],
        measures: ["accounts"],
        by: "month",
        orderBy: [
          { field: "period", direction: "asc" },
          { field: "accounts", direction: "desc" },
        ],
        limitBy: { n: 3, by: ["period"] },
      });
      expect(topPerGroupOf(reopened)).toEqual(top);
      // Only the count changed: the sort stays as it is.
      const five = withTopPerGroup(reopened, { ...top, n: 5 });
      expect(five).toEqual({ limitBy: { n: 5, by: ["period"] } });
      // Taken away, the sort stays with the tile.
      expect(draftQuery(patched(reopened, withTopPerGroup(reopened, null)))).toEqual({
        dimensions: ["country"],
        measures: ["accounts"],
        by: "month",
        orderBy: query.orderBy,
      });
    });

    it("offers Top N per group only with two groups and a value to rank", () => {
      expect(topPerGroupBlocked(base({ measures: ["accounts"], dimensions: ["country"] }))).toBe(
        "Needs two groups, e.g. Country by month.",
      );
      expect(topPerGroupBlocked(base({ dimensions: ["country", "plan"] }))).toBe(
        "Pick a measure to rank by.",
      );
      const draft = base({ measures: ["accounts"], dimensions: ["country", "plan"] });
      expect(newTopPerGroup(draft)).toMatchObject({ by: ["country"], field: "accounts" });
    });

    it("keeps Top N per group in the draft while its sort or group is away", () => {
      const draft = base({ measures: ["accounts"], dimensions: ["country"], by: "month" });
      const top = patched(draft, withTopPerGroup(draft, newTopPerGroup(draft)));
      const noGrain = patched(top, { by: null });
      expect(draftQuery(noGrain)).not.toHaveProperty("limitBy");
      expect(draftQuery(patched(noGrain, { by: "month" })).limitBy).toEqual({
        n: 3,
        by: ["period"],
      });
    });

    it("builds top 5 plans by revenue, the rest as Other, as chat writes it", () => {
      const draft = base({ measures: ["revenue"], dimensions: ["plan"], by: "month" });
      expect(topValuesBlocked(draft, accounts)).toBeNull();
      // Over months, a row limit would cut rows rather than plans: the rest go in Other.
      const top = newTopValues(draft, accounts)!;
      expect(top).toEqual({ n: 5, dimension: "plan", measure: "revenue", other: true });
      const { query, reopened } = roundTrip(patched(draft, withTopValues(draft, top)));
      expect(query).toEqual({
        dimensions: ["plan"],
        measures: ["revenue"],
        by: "month",
        other: { dimension: "plan", n: 5, measure: "revenue" },
      });
      expect(topValuesOf(reopened)).toEqual(top);
      // A name for the rest is saved with it.
      const named = patched(reopened, withTopValues(reopened, { ...top, label: "Rest" }));
      expect(draftQuery(named).other).toEqual({
        dimension: "plan",
        n: 5,
        measure: "revenue",
        label: "Rest",
      });
    });

    it("keeps the top values as a sort and row limit over one group, or with Other", () => {
      const draft = base({ measures: ["revenue"], dimensions: ["plan"] });
      const top = newTopValues(draft, accounts)!;
      expect(top).toEqual({ n: 5, dimension: "plan", measure: "revenue", other: false });
      const plain = patched(draft, withTopValues(draft, top));
      expect(draftQuery(plain)).toEqual({
        dimensions: ["plan"],
        measures: ["revenue"],
        orderBy: [{ field: "revenue", direction: "desc" }],
        limit: 5,
      });
      // A sort and limit like that reads back as the top values.
      expect(topValuesOf(plain)).toEqual(top);
      // The rest as Other: the limit goes, the sort stays.
      const other = patched(plain, withTopValues(plain, { ...top, other: true }));
      expect(draftQuery(other)).toEqual({
        dimensions: ["plan"],
        measures: ["revenue"],
        orderBy: [{ field: "revenue", direction: "desc" }],
        other: { dimension: "plan", n: 5, measure: "revenue" },
      });
      expect(patched(other, withTopValues(other, null)).other).toBeNull();
      expect(patched(plain, withTopValues(plain, null))).toMatchObject({
        orderBy: [],
        limit: null,
      });
    });

    it("offers Other only on a local text group, without joined fields", () => {
      expect(topValuesBlocked(base({ measures: ["revenue"] }), accounts)).toBe(
        "Pick a group first, e.g. Plan.",
      );
      const seats = base({ measures: ["revenue"], dimensions: ["seats"], by: "month" });
      expect(otherBlocked(seats, accounts)).toMatch(
        /isn't a text field, so the rest can't be grouped as Other/,
      );
      expect(topValuesBlocked(seats, accounts)).toMatch(/isn't a text field/);
      const joined = base({ measures: ["revenue"], dimensions: ["plan", "owner.team"] });
      expect(otherBlocked(joined, accounts)).toBe("Other can't be combined with joined fields.");
      // One group and no grain: the top values can still be a sort and limit.
      expect(
        topValuesBlocked(base({ measures: ["revenue"], dimensions: ["seats"] }), accounts),
      ).toBe(null);
    });

    it("holds Other back for a measure that reads one row's value", () => {
      for (const measure of ["seat_count", "seat_count_7d"]) {
        const draft = base({ measures: ["revenue", measure], dimensions: ["plan"], by: "month" });
        expect(otherBlocked(draft, accounts)).toMatch(
          /^Seat count( \(7 days\))? is one row's value, not a total, so the rest can't be grouped as Other\.$/,
        );
        // Over time, Top N needs Other, so it's held back too; a plain top 5 still works.
        expect(topValuesBlocked(draft, accounts)).toMatch(/one row's value/);
        expect(
          topValuesBlocked(base({ measures: [measure], dimensions: ["plan"] }), accounts),
        ).toBe(null);
      }
      expect(
        otherBlocked(base({ measures: ["revenue"], dimensions: ["plan"], by: "month" }), accounts),
      ).toBe(null);
    });

    it("builds countries with more than 100 accounts, on a measure or a calculation", () => {
      const draft = base({ measures: ["accounts"], dimensions: ["country"] });
      const added = newHaving(draft)!;
      expect(added).toEqual({ measure: "accounts", operator: "gt", value: 0 });
      const condition = { ...added, operator: "gt" as const, value: 100 };
      const { query, reopened } = roundTrip(patched(draft, { having: [condition] }));
      expect(query).toEqual({
        dimensions: ["country"],
        measures: ["accounts"],
        having: [{ measure: "accounts", operator: "gt", value: 100 }],
      });
      expect(reopened.having).toEqual(query.having);

      // A calculation's column takes a condition too.
      const ranked = patched(draft, {
        calculations: [{ name: "accounts_rank", rank: { measure: "accounts" } }],
        having: [{ measure: "accounts_rank", operator: "lte", value: 3 }],
      });
      expect(roundTrip(ranked).query.having).toEqual([
        { measure: "accounts_rank", operator: "lte", value: 3 },
      ]);
    });

    it("carries a condition's value over to another comparison", () => {
      const more = { measure: "accounts", operator: "gt" as const, value: 100 };
      expect(withOperator(more, "between")).toEqual({
        measure: "accounts",
        operator: "between",
        value: [100, 100],
      });
      expect(withOperator(more, "in")).toEqual({
        measure: "accounts",
        operator: "in",
        value: [100],
      });
      expect(
        withOperator({ measure: "accounts", operator: "between", value: [5, 50] }, "lte"),
      ).toEqual({ measure: "accounts", operator: "lte", value: 5 });
      expect(newHaving(base({ dimensions: ["country"] }))).toBeNull();
    });

    it("sets segments, empty periods, the timezone and the time field, and reopens them", () => {
      const draft = base({
        measures: ["accounts"],
        by: "week",
        segments: ["enterprise"],
        fill: true,
        timezone: "Europe/Madrid",
        timeKey: "renewed_at",
      });
      const { query, reopened } = roundTrip(draft);
      expect(query).toEqual({
        measures: ["accounts"],
        by: "week",
        segments: ["enterprise"],
        fill: true,
        timezone: "Europe/Madrid",
        timeKey: "renewed_at",
      });
      expect(reopened).toMatchObject({
        segments: ["enterprise"],
        fill: true,
        timezone: "Europe/Madrid",
        timeKey: "renewed_at",
      });
      expect(missingFields(reopened, accounts)).toEqual([]);
      // Empty periods exist only under a grain; the draft keeps the choice for when one comes back.
      expect(draftQuery(patched(draft, { by: null }))).not.toHaveProperty("fill");
      expect(draftQuery(patched(draft, { by: null })).timezone).toBe("Europe/Madrid");
    });

    it("names a segment or time field the catalog lacks", () => {
      const draft = base({
        measures: ["accounts"],
        by: "week",
        segments: ["enterprise", "churned"],
        timeKey: "closed_at",
      });
      expect(missingFields(draft, accounts)).toEqual(["churned", "closed_at"]);
      // Without alternates the catalog lists no time fields, so none is named.
      expect(missingFields(draft, { ...accounts, timeKeys: undefined })).toEqual(["churned"]);
    });

    it("names the measure Other ranks by when the catalog lacks it", () => {
      const draft = base({
        measures: ["accounts"],
        dimensions: ["plan"],
        other: { dimension: "plan", n: 5, measure: "mrr" },
      });
      expect(missingFields(draft, accounts)).toEqual(["mrr"]);
    });
  });
});
