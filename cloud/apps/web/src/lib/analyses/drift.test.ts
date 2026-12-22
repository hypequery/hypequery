import { describe, expect, it } from "vitest";
import type { AnalysisDocument } from "./document";
import { brokenSharedFilters, brokenTiles, documentDrift } from "./drift";

const deployment = {
  datasets: [
    {
      name: "shipments",
      endpoint: { path: "/shipments" },
      dimensions: [
        { name: "carrier", filterable: true },
        { name: "accountId", filterable: true },
      ],
      measures: [{ name: "shipments" }, { name: "onTimeRate" }],
      filters: [{ name: "region" }],
      timeField: "shippedAt",
      relationships: [{ name: "customer", target: "customers" }],
    },
    {
      name: "customers",
      endpoint: { path: "/customers" },
      dimensions: [{ name: "segment", filterable: true }],
      measures: [{ name: "customerCount" }],
      filters: [],
      relationships: [],
    },
    { name: "internal", dimensions: [], measures: [], filters: [], relationships: [] },
  ],
} as never;

function document(tiles: AnalysisDocument["tiles"]): AnalysisDocument {
  return { version: 1, title: "x", tiles, filters: [] };
}

const tile = (id: string, dataset: string, query: Record<string, unknown>, chart = {}) =>
  ({
    id,
    title: id,
    dataset,
    query,
    chart: { type: "bar", ...chart },
  }) as AnalysisDocument["tiles"][number];

describe("broken tiles", () => {
  it("passes tiles whose fields all still exist, including joined ones", () => {
    const ok = tile(
      "ok",
      "shipments",
      { dimensions: ["carrier", "customer.segment"], measures: ["shipments"] },
      { x: "carrier", y: ["shipments"] },
    );
    expect(brokenTiles(document([ok]), deployment)).toEqual([]);
  });

  it("names the fields a publish removed, from the query, filters and chart", () => {
    const removed = tile(
      "removed",
      "shipments",
      {
        measures: ["freightCost"],
        filters: [
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "lane" },
            right: { kind: "literal", value: "x" },
          },
        ],
      },
      { series: "serviceLevel" },
    );
    expect(brokenTiles(document([removed]), deployment)).toEqual([
      {
        tileId: "removed",
        reason: "fields-missing",
        missing: ["freightCost", "lane", "serviceLevel"],
      },
    ]);
  });

  it("catches what the data plane would refuse: joined measures, filters as fields, period without time", () => {
    const tiles = [
      tile("joined-measure", "shipments", { measures: ["customer.customerCount"] }),
      tile("filter-as-dimension", "shipments", { dimensions: ["region"] }),
      tile("no-time", "customers", { measures: ["customerCount"], by: "month" }),
    ];
    expect(brokenTiles(document(tiles), deployment).map((b) => [b.tileId, b.missing])).toEqual([
      ["joined-measure", ["customer.customerCount"]],
      ["filter-as-dimension", ["region"]],
      ["no-time", ["period"]],
    ]);
  });

  it("takes a measure through a relationship once Published runs it, but not as a calculation's input", () => {
    const joins = {
      datasets: [
        {
          name: "orders",
          endpoint: { path: "/orders" },
          dimensions: [{ name: "region" }],
          measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
          filters: [],
          relationships: [
            { name: "customer", kind: "belongsTo", target: "customers", queryable: true },
          ],
        },
        {
          name: "customers",
          endpoint: { path: "/customers" },
          // Core's relationship-measure rule reads each target dimension's source.
          dimensions: [{ name: "segment", source: { kind: "column", column: "segment" } }],
          measures: [
            { name: "customerCount", aggregation: "countDistinct", field: "id", filters: [] },
            { name: "lifetimeValue", aggregation: "sum", field: "amount", filters: [] },
          ],
          filters: [],
          relationships: [],
        },
      ],
    } as never;
    const tiles = [
      tile("joined", "orders", { measures: ["revenue", "customer.customerCount"] }),
      // sum through belongsTo: Core refuses it.
      tile("fan-out", "orders", { measures: ["customer.lifetimeValue"] }),
      tile("calculated", "orders", {
        measures: ["customer.customerCount"],
        calculations: [{ name: "share", share: { measure: "customer.customerCount" } }],
      }),
    ];
    const broken = (options?: { joinedMeasures: boolean }, allowed?: Set<string>) =>
      brokenTiles(document(tiles), joins, allowed, options).map((b) => [b.tileId, b.missing]);
    expect(broken({ joinedMeasures: true })).toEqual([
      ["fan-out", ["customer.lifetimeValue"]],
      ["calculated", ["customer.customerCount"]],
    ]);
    // Published runs them by default.
    expect(broken()).toEqual(broken({ joinedMeasures: true }));
    // Through a join into a dataset the viewer can't see, or with them switched off: missing.
    expect(broken({ joinedMeasures: true }, new Set(["orders"]))[0]).toEqual([
      "joined",
      ["customer.customerCount"],
    ]);
    expect(broken({ joinedMeasures: false })[0]).toEqual(["joined", ["customer.customerCount"]]);
  });

  it("treats a join into a dataset the viewer can't see as missing", () => {
    const joined = tile("joined", "shipments", { dimensions: ["customer.segment"] });
    expect(brokenTiles(document([joined]), deployment, new Set(["shipments"]))).toEqual([
      { tileId: "joined", reason: "fields-missing", missing: ["customer.segment"] },
    ]);
  });

  it("names shared filters no tile's dataset declares any more", () => {
    const withFilters = {
      ...document([tile("t", "shipments", { measures: ["shipments"] })]),
      filters: [
        { filter: "region", operator: "eq", value: "EMEA" },
        { filter: "lane", operator: "eq", value: "x" },
      ],
    } as AnalysisDocument;
    expect(brokenSharedFilters(withFilters, deployment)).toEqual(["lane"]);
  });

  it("keeps implied local and joined filterable dimensions in drift", () => {
    const withFilters = {
      ...document([tile("t", "shipments", { measures: ["shipments"] })]),
      filters: [
        { filter: "carrier", operator: "eq", value: "DHL" },
        { filter: "customer.segment", operator: "eq", value: "SMB" },
      ],
    } as AnalysisDocument;
    expect(brokenSharedFilters(withFilters, deployment)).toEqual([]);
    expect(brokenTiles(withFilters, deployment)).toEqual([]);
  });

  it("treats a joined filter into a hidden dataset as missing", () => {
    const withFilters = {
      ...document([tile("t", "shipments", { measures: ["shipments"] })]),
      filters: [{ filter: "customer.segment", operator: "eq", value: "SMB" }],
    } as AnalysisDocument;
    expect(brokenSharedFilters(withFilters, deployment, new Set(["shipments"]))).toEqual([
      "customer.segment",
    ]);
    expect(documentDrift(withFilters, deployment, new Set(["shipments"])).brokenFilters).toEqual([
      "customer.segment",
    ]);
  });

  it("flags a dataset that is gone, unpublished, or outside the viewer's set", () => {
    const tiles = [
      tile("gone", "orders", { measures: ["revenue"] }),
      tile("unpublished", "internal", { measures: ["x"] }),
      tile("customers", "customers", { dimensions: ["segment"] }),
    ];
    expect(
      brokenTiles(document(tiles), deployment, new Set(["shipments", "internal"])).map((b) => [
        b.tileId,
        b.reason,
      ]),
    ).toEqual([
      ["gone", "dataset-unavailable"],
      ["unpublished", "dataset-unavailable"],
      ["customers", "dataset-unavailable"],
    ]);
  });
});

describe("document drift", () => {
  const filtered = {
    ...document([tile("a", "shipments", { measures: ["shipments"] }), tile("b", "orders", {})]),
    filters: [{ filter: "region", operator: "eq", value: "EMEA" }],
  } as AnalysisDocument;

  it("breaks every tile and filter while nothing is published", () => {
    expect(documentDrift(filtered, undefined, new Set(["shipments"]))).toEqual({
      brokenTiles: [
        { tileId: "a", reason: "dataset-unavailable", missing: [] },
        { tileId: "b", reason: "dataset-unavailable", missing: [] },
      ],
      brokenFilters: ["region"],
    });
  });

  it("is the broken tiles and filters against the published contract", () => {
    expect(documentDrift(filtered, deployment, new Set(["shipments"]))).toEqual({
      brokenTiles: brokenTiles(filtered, deployment, new Set(["shipments"])),
      brokenFilters: [],
    });
  });
});

describe("broken tiles with Core's analysis fields", () => {
  const eq = (name: string) => ({
    kind: "comparison",
    operator: "eq",
    left: { kind: "reference", name },
    right: { kind: "literal", value: "x" },
  });

  it("reads the filters inside and/or/not groups", () => {
    const grouped = tile("grouped", "shipments", {
      measures: ["shipments"],
      filters: [
        { kind: "logical", operator: "or", operands: [eq("carrier"), eq("lane")] },
        { kind: "logical", operator: "not", operand: eq("depot") },
      ],
    });
    expect(brokenTiles(document([grouped]), deployment)).toEqual([
      { tileId: "grouped", reason: "fields-missing", missing: ["depot", "lane"] },
    ]);
  });

  it("knows a calculation's columns, and needs the measures and filters it reads", () => {
    const calculated = tile(
      "calculated",
      "shipments",
      {
        dimensions: ["carrier"],
        measures: ["shipments"],
        by: "month",
        calculations: [
          { name: "mom", compare: { to: "previousPeriod", measures: ["shipments"] } },
          { name: "late", filter: { measure: "lateShipments", where: [eq("region")] } },
          { name: "on_time", window: { measure: "onTimeRate", cumulative: true } },
        ],
        orderBy: [{ field: "shipments_change_pct", direction: "desc" }],
        limitBy: { n: 3, by: ["carrier"] },
      },
      { x: "period", y: ["shipments", "shipments_change_pct", "late", "on_time"] },
    );
    expect(brokenTiles(document([calculated]), deployment)).toEqual([
      { tileId: "calculated", reason: "fields-missing", missing: ["lateShipments"] },
    ]);
  });

  it("needs the segments and time key a tile names", () => {
    const segmented = tile("segmented", "shipments", {
      measures: ["shipments"],
      by: "month",
      segments: ["priority"],
      timeKey: "deliveredAt",
    });
    // A contract 2 dataset declares no segments and only its time field.
    expect(brokenTiles(document([segmented]), deployment)).toEqual([
      { tileId: "segmented", reason: "fields-missing", missing: ["deliveredAt", "priority"] },
    ]);
    const onTimeField = tile("on-time-field", "shipments", {
      measures: ["shipments"],
      by: "month",
      timeKey: "shippedAt",
    });
    expect(brokenTiles(document([onTimeField]), deployment)).toEqual([]);
  });
});
