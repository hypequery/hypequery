import { describe, expect, it } from "vitest";
import { tilePreviewSchema } from "@/lib/dashboards/tile-endpoint";
import { analysisDocumentSchema, MAX_ANALYSIS_TILES } from "./document";
import { applyAnalysisOperations } from "./operations";

const tile = (id = "t1") => ({
  id,
  title: "On-time rate by week",
  dataset: "shipments",
  query: { measures: ["onTimeRate"], by: "week" },
  chart: { type: "line", x: "period", y: ["onTimeRate"], format: { kind: "percent", decimals: 1 } },
});

const valid = { version: 1, title: "Carrier performance", tiles: [tile()] };

describe("analysis documents", () => {
  it("accepts a declarative document and defaults shared filters", () => {
    expect(analysisDocumentSchema.parse(valid)).toEqual({ ...valid, filters: [] });
  });

  it("keeps accepting stored minute and hour tiles, so dashboards that have them still save", () => {
    const hourly = { ...tile("t2"), query: { measures: ["onTimeRate"], by: "hour" } };
    const minutely = { ...tile("t3"), query: { measures: ["onTimeRate"], by: "minute" } };
    const document = analysisDocumentSchema.parse({ ...valid, tiles: [tile(), hourly, minutely] });
    expect(document.tiles.map((each) => each.query.by)).toEqual(["week", "hour", "minute"]);
    const edited = applyAnalysisOperations(document, [
      { op: "update_tile", tileId: "t1", title: "On-time rate" },
    ]);
    expect(edited.ok).toBe(true);
    // New ones group by what chat offers.
    const regrained = applyAnalysisOperations(document, [
      { op: "update_tile", tileId: "t1", query: { measures: ["onTimeRate"], by: "hour" } },
    ]);
    expect(regrained.ok).toBe(false);
    expect(tilePreviewSchema.safeParse({ tile: hourly }).success).toBe(true);
  });

  it("accepts shared filters and both kinds of date range", () => {
    for (const dateRange of [
      { preset: "last-30-days" },
      { from: "2026-07-01", to: "2026-09-30" },
    ]) {
      expect(
        analysisDocumentSchema.safeParse({
          ...valid,
          dateRange,
          filters: [{ filter: "region", operator: "eq", value: "EMEA" }],
        }).success,
      ).toBe(true);
    }
  });

  it("accepts value-free null checks in tile and shared filters", () => {
    const isSet = {
      kind: "comparison",
      operator: "isNotNull",
      left: { kind: "reference", name: "deliveredAt" },
    };
    const parsed = analysisDocumentSchema.parse({
      ...valid,
      tiles: [{ ...tile(), query: { measures: ["onTimeRate"], filters: [isSet] } }],
      filters: [{ filter: "deliveredAt", operator: "isNull" }],
    });
    expect(parsed.tiles[0]!.query.filters).toEqual([isSet]);
    expect(parsed.filters).toEqual([{ filter: "deliveredAt", operator: "isNull" }]);
  });

  it("accepts having on selected measures and a query timezone", () => {
    const parsed = analysisDocumentSchema.parse({
      ...valid,
      tiles: [
        {
          ...tile(),
          query: {
            measures: ["active_users"],
            dimensions: ["country"],
            having: [{ measure: "active_users", operator: "gte", value: 20 }],
            timezone: "Europe/Madrid",
          },
        },
      ],
    });
    expect(parsed.tiles[0]!.query).toMatchObject({
      having: [{ measure: "active_users", operator: "gte", value: 20 }],
      timezone: "Europe/Madrid",
    });
  });

  it("checks a tile's timezone name when it is saved, not on every run", () => {
    const withZone = (timezone: string) =>
      analysisDocumentSchema.safeParse({
        ...valid,
        tiles: [{ ...tile(), query: { measures: ["onTimeRate"], timezone } }],
      });
    // IANA names ICU lists under older IDs, aliases, and UTC all pass.
    for (const name of [
      "Europe/Madrid",
      "Asia/Kolkata",
      "Europe/Kyiv",
      "America/Argentina/Buenos_Aires",
      "America/Port-au-Prince",
      "US/Eastern",
      "Etc/GMT+5",
      "UTC",
    ])
      expect(withZone(name).success, name).toBe(true);
    for (const name of ["Madrid", "europe/madrid", "Europe/Madri", "CEST"]) {
      const parsed = withZone(name);
      expect(parsed.success, name).toBe(false);
      expect(parsed.error?.issues[0]).toMatchObject({
        path: ["tiles", 0, "query", "timezone"],
        message: 'Use an IANA timezone name, e.g. "Europe/Madrid"; omit it for UTC.',
      });
    }
  });

  it.each([
    [
      "code or markup where a chart goes",
      { ...valid, tiles: [{ ...tile(), chart: { type: "html", body: "<script>" } }] },
    ],
    ["an unknown key anywhere", { ...valid, tiles: [{ ...tile(), sql: "SELECT 1" }] }],
    ["a tile selecting nothing", { ...valid, tiles: [{ ...tile(), query: {} }] }],
    [
      "having on a measure that is not selected",
      {
        ...valid,
        tiles: [
          {
            ...tile(),
            query: {
              measures: ["revenue"],
              having: [{ measure: "active_users", operator: "gte", value: 20 }],
            },
          },
        ],
      },
    ],
    ["duplicate tile ids", { ...valid, tiles: [tile("a"), tile("a")] }],
    [
      "too many tiles",
      { ...valid, tiles: Array.from({ length: MAX_ANALYSIS_TILES + 1 }, (_, i) => tile(`t${i}`)) },
    ],
    [
      "a malformed field name",
      { ...valid, tiles: [{ ...tile(), query: { measures: ["a.b.c"] } }] },
    ],
    ["a backwards date range", { ...valid, dateRange: { from: "2026-10-01", to: "2026-09-01" } }],
    ["another version", { ...valid, version: 2 }],
    [
      "a nested filter",
      {
        ...valid,
        tiles: [
          {
            ...tile(),
            query: {
              measures: ["x"],
              filters: [{ kind: "logical", operator: "or", operands: [] }],
            },
          },
        ],
      },
    ],
    [
      "a deeply nested value",
      {
        ...valid,
        tiles: [
          {
            ...tile(),
            query: {
              measures: ["x"],
              filters: [
                {
                  kind: "comparison",
                  operator: "eq",
                  left: { kind: "reference", name: "region" },
                  right: {
                    kind: "literal",
                    value: JSON.parse("[".repeat(5000) + "]".repeat(5000)),
                  },
                },
              ],
            },
          },
        ],
      },
    ],
    [
      "an object as a shared filter value",
      { ...valid, filters: [{ filter: "region", operator: "eq", value: { a: 1 } }] },
    ],
    [
      "a null check with a right side",
      {
        ...valid,
        tiles: [
          {
            ...tile(),
            query: {
              measures: ["x"],
              filters: [
                {
                  kind: "comparison",
                  operator: "isNotNull",
                  left: { kind: "reference", name: "deliveredAt" },
                  right: { kind: "literal", value: null },
                },
              ],
            },
          },
        ],
      },
    ],
    [
      "a value comparison without a right side",
      {
        ...valid,
        tiles: [
          {
            ...tile(),
            query: {
              measures: ["x"],
              filters: [
                { kind: "comparison", operator: "eq", left: { kind: "reference", name: "r" } },
              ],
            },
          },
        ],
      },
    ],
    [
      "a shared null check with a value",
      { ...valid, filters: [{ filter: "deliveredAt", operator: "isNull", value: null }] },
    ],
    [
      "a shared value filter without a value",
      { ...valid, filters: [{ filter: "region", operator: "eq" }] },
    ],
  ])("refuses %s", (_, document) => {
    expect(analysisDocumentSchema.safeParse(document).success).toBe(false);
  });

  it("refuses NUL in any text, which Postgres can't store", () => {
    const parsed = analysisDocumentSchema.safeParse({
      version: 1,
      title: "Over\u0000view",
      tiles: [],
    });
    expect(parsed.success).toBe(false);
  });
});
