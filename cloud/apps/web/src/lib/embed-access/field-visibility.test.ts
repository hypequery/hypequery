import { describe, expect, it } from "vitest";
import {
  fieldVisibilityFor,
  impliedFilterNames,
  queryUsesOnlyVisibleFields,
  visibleFieldsOf,
} from "./field-visibility";

const dimension = (name: string) => ({
  name,
  type: "string",
  source: { kind: "column", column: name },
  filterable: true,
  groupable: true,
});
const shipments = {
  name: "shipments",
  timeField: "shippedAt",
  dimensions: ["carrier", "region", "accountId", "shippedAt", "cost"].map(dimension),
  measures: [
    { name: "shipments", aggregation: "count", field: "carrier", filters: [] },
    { name: "freightCost", aggregation: "sum", field: "cost", filters: [] },
    {
      kind: "derived",
      name: "costPerShipment",
      uses: [
        { alias: "c", measure: "freightCost" },
        { alias: "n", measure: "shipments" },
      ],
    },
  ],
  filters: [
    { name: "region", field: "region", operators: ["eq"] },
    { name: "accountId", field: "accountId", operators: ["eq"] },
  ],
  relationships: [
    { name: "customer", target: "customers", from: "accountId", to: "id", queryable: true },
  ],
} as never;
const customers = {
  name: "customers",
  dimensions: ["id", "segment", "creditLimit"].map(dimension),
  measures: [],
  filters: [],
  relationships: [],
} as never;
const datasets = new Map([
  ["shipments", shipments],
  ["customers", customers],
]);
const impliedShipments = impliedFilterNames(shipments);

describe("embedded field visibility (Core resolver, RFC 0019)", () => {
  it("narrows dimensions, filters, measures and the time field", () => {
    const visible = visibleFieldsOf(shipments, datasets, {
      shipments: { dimensions: ["carrier", "region"], measures: ["shipments", "costPerShipment"] },
    })!;
    expect([...visible.dimensions]).toEqual(["carrier", "region"]);
    // costPerShipment would reveal the hidden freightCost.
    expect([...visible.measures]).toEqual(["shipments"]);
    expect([...visible.filters]).toEqual(["region"]);
    expect(visible.timeField).toBe(false);
  });

  it("exposes a join only with its key and the target's own entry", () => {
    const keyHidden = visibleFieldsOf(shipments, datasets, {
      shipments: { dimensions: ["carrier"], measures: "*" },
      customers: { dimensions: "*", measures: "*" },
    })!;
    expect([...keyHidden.dimensions].some((name) => name.startsWith("customer."))).toBe(false);
    const keyShown = visibleFieldsOf(shipments, datasets, {
      shipments: { dimensions: ["carrier", "accountId"], measures: "*" },
      customers: { dimensions: ["segment"], measures: [] },
    })!;
    expect(keyShown.dimensions.has("customer.segment")).toBe(true);
    expect(keyShown.dimensions.has("customer.creditLimit")).toBe(false);
  });

  it("refuses queries naming anything hidden, wherever it appears", () => {
    const visible = visibleFieldsOf(shipments, datasets, {
      shipments: { dimensions: ["carrier", "region"], measures: ["shipments"] },
    })!;
    const comparison = (name: string) => ({
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name },
      right: { kind: "literal", value: 1 },
    });
    expect(
      queryUsesOnlyVisibleFields(
        { dimensions: ["carrier"], measures: ["shipments"], filters: [comparison("region")] },
        visible,
        impliedShipments,
      ),
    ).toBe(true);
    for (const body of [
      { measures: ["freightCost"] },
      { dimensions: ["cost"] },
      { measures: ["shipments"], filters: [comparison("accountId")] },
      { measures: ["shipments"], orderBy: [{ field: "freightCost", direction: "desc" }] },
      { measures: ["shipments"], by: "month" },
      { dimensions: ["customer.segment"] },
    ]) {
      expect(queryUsesOnlyVisibleFields(body, visible, impliedShipments)).toBe(false);
    }
  });

  // Core accepts a filter on a filterable local dimension it can see, declared or not
  // (`protocolFilterCapabilities`): chat answers filter on the time field this way.
  it("accepts a filter on a visible filterable dimension, the time field included, as Core does", () => {
    const visible = visibleFieldsOf(shipments, datasets, {
      shipments: { dimensions: ["carrier", "shippedAt"], measures: ["shipments"] },
    })!;
    const implied = impliedFilterNames(shipments);
    const lastYear = {
      kind: "comparison",
      operator: "inDateRange",
      left: { kind: "reference", name: "shippedAt" },
      right: { kind: "literal", value: "last 12 months" },
    };
    expect(
      queryUsesOnlyVisibleFields(
        { measures: ["shipments"], by: "month", filters: [lastYear] },
        visible,
        implied,
      ),
    ).toBe(true);
    expect(
      queryUsesOnlyVisibleFields(
        {
          measures: ["shipments"],
          filters: [{ ...lastYear, operator: "eq", left: { kind: "reference", name: "carrier" } }],
        },
        visible,
        implied,
      ),
    ).toBe(true);
    // The same filter with the time field hidden is refused.
    const timeHidden = visibleFieldsOf(shipments, datasets, {
      shipments: { dimensions: ["carrier"], measures: ["shipments"] },
    })!;
    expect(
      queryUsesOnlyVisibleFields(
        { measures: ["shipments"], filters: [lastYear] },
        timeHidden,
        implied,
      ),
    ).toBe(false);
  });

  it("refuses what Core refuses: a declared filter over a hidden field, an unfilterable dimension", () => {
    const orders = {
      name: "orders",
      dimensions: [
        dimension("status"),
        dimension("statusCode"),
        { ...dimension("notes"), filterable: false },
      ],
      measures: [{ name: "orders", aggregation: "count", field: "status", filters: [] }],
      // `status` names a declared filter over the hidden `statusCode`, replacing the dimension's.
      filters: [{ name: "status", field: "statusCode", operators: ["eq"] }],
      relationships: [],
    } as never;
    const visible = visibleFieldsOf(orders, new Map([["orders", orders]]), {
      orders: { dimensions: ["status", "notes"], measures: ["orders"] },
    })!;
    const implied = impliedFilterNames(orders);
    expect([...implied]).toEqual(["statusCode"]);
    const on = (name: string) => ({
      measures: ["orders"],
      filters: [
        {
          kind: "comparison",
          operator: "eq",
          left: { kind: "reference", name },
          right: { kind: "literal", value: "x" },
        },
      ],
    });
    expect(queryUsesOnlyVisibleFields(on("status"), visible, implied)).toBe(false);
    expect(queryUsesOnlyVisibleFields(on("notes"), visible, implied)).toBe(false);
    expect(queryUsesOnlyVisibleFields(on("statusCode"), visible, implied)).toBe(false);
  });

  it("fails closed on filters nested past what it reads, and reads as deep as Core accepts", () => {
    const visible = visibleFieldsOf(shipments, datasets, {
      shipments: { dimensions: ["carrier", "region"], measures: ["shipments"] },
    })!;
    const comparison = (name: string) => ({
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name },
      right: { kind: "literal", value: 1 },
    });
    const nested = (leaf: unknown, depth: number): unknown =>
      depth === 0 ? leaf : { kind: "logical", operator: "not", operand: nested(leaf, depth - 1) };
    // Core accepts expressions 16 nodes deep: a visible field that deep passes.
    expect(
      queryUsesOnlyVisibleFields(
        { measures: ["shipments"], filters: [nested(comparison("region"), 15)] },
        visible,
        impliedShipments,
      ),
    ).toBe(true);
    // Deeper than the walk reads, a hidden field must not slip through unread.
    expect(
      queryUsesOnlyVisibleFields(
        { measures: ["shipments"], filters: [nested(comparison("accountId"), 60)] },
        visible,
        impliedShipments,
      ),
    ).toBe(false);
    const flat = (leaf: unknown, depth: number): unknown =>
      depth === 0 ? leaf : { not: flat(leaf, depth - 1) };
    expect(
      queryUsesOnlyVisibleFields(
        {
          measures: ["shipments"],
          filters: [flat({ field: "accountId", operator: "eq", value: 1 }, 60)],
        },
        visible,
        impliedShipments,
      ),
    ).toBe(false);
  });

  it("shows a measure through a relationship with the join and the target's measure", () => {
    const orders = {
      name: "orders",
      dimensions: ["status", "customerId"].map(dimension),
      measures: [{ name: "revenue", aggregation: "sum", field: "status", filters: [] }],
      filters: [],
      relationships: [
        {
          name: "customer",
          kind: "belongsTo",
          target: "buyers",
          from: "customerId",
          to: "id",
          queryable: true,
        },
      ],
    } as never;
    const buyers = {
      name: "buyers",
      dimensions: ["id", "segment"].map(dimension),
      measures: [
        { name: "buyerCount", aggregation: "countDistinct", field: "id", filters: [] },
        { name: "firstSegment", aggregation: "min", field: "segment", filters: [] },
        // sum through belongsTo: Core refuses it, so it's never visible as a join.
        { name: "spend", aggregation: "sum", field: "id", filters: [] },
      ],
      filters: [],
      relationships: [],
    } as never;
    const both = new Map([
      ["orders", orders],
      ["buyers", buyers],
    ]);
    const measures = (permission: Parameters<typeof visibleFieldsOf>[2]) => [
      ...visibleFieldsOf(orders, both, permission)!.measures,
    ];
    expect(
      measures({
        orders: { dimensions: ["status", "customerId"], measures: "*" },
        buyers: { dimensions: [], measures: ["buyerCount", "spend"] },
      }),
    ).toEqual(["revenue", "customer.buyerCount"]);
    // The join key hidden, or the target outside the set: no join, so no joined measure.
    expect(
      measures({
        orders: { dimensions: ["status"], measures: "*" },
        buyers: { dimensions: "*", measures: "*" },
      }),
    ).toEqual(["revenue"]);
    expect(measures({ orders: { dimensions: "*", measures: "*" } })).toEqual(["revenue"]);
    const visible = visibleFieldsOf(orders, both, {
      orders: { dimensions: "*", measures: "*" },
      buyers: { dimensions: [], measures: ["buyerCount"] },
    })!;
    expect(
      queryUsesOnlyVisibleFields({ measures: ["customer.buyerCount"] }, visible, impliedShipments),
    ).toBe(true);
    expect(
      queryUsesOnlyVisibleFields(
        { measures: ["customer.firstSegment"] },
        visible,
        impliedShipments,
      ),
    ).toBe(false);
  });

  it("hides a dataset the permission set doesn't list", () => {
    expect(
      visibleFieldsOf(customers, datasets, { shipments: { dimensions: "*", measures: "*" } }),
    ).toBeNull();
  });
});

describe("fieldVisibilityFor", () => {
  const everything = { dimensions: "*", measures: "*" } as const;

  it("sends only the queried dataset and its relationship targets", () => {
    const record = fieldVisibilityFor(shipments, datasets, {
      shipments: everything,
      customers: everything,
      unrelated: everything,
    });
    expect(record).toEqual({
      kind: "hypequery-field-visibility",
      version: 1,
      datasets: { shipments: everything, customers: everything },
    });
  });

  it("resolves exactly as the whole permission set does", () => {
    const permission = {
      shipments: { dimensions: ["carrier", "accountId"], measures: ["shipments"] },
      customers: { dimensions: ["segment"], measures: [] },
      unrelated: everything,
    } as const;
    const narrowed = fieldVisibilityFor(shipments, datasets, permission).datasets;
    expect(visibleFieldsOf(shipments, datasets, narrowed)).toEqual(
      visibleFieldsOf(shipments, datasets, permission),
    );
  });

  it("trims lists to the release's fields, so a full-size permission set still fits", () => {
    // The largest lists the schema accepts: 1,024 names of 128 characters,
    // only two of them real. Sent as saved, this is over 260 KB.
    const filler = (prefix: string) =>
      Array.from({ length: 1_022 }, (_, i) => `${prefix}${i}`.padEnd(128, "x"));
    const permission = {
      shipments: {
        dimensions: [...filler("d"), "carrier", "accountId"],
        measures: [...filler("m"), "shipments", "freightCost"],
      },
      customers: { dimensions: [...filler("c"), "segment"], measures: [] },
    };
    const record = fieldVisibilityFor(shipments, datasets, permission);
    expect(record.datasets).toEqual({
      shipments: { dimensions: ["carrier", "accountId"], measures: ["shipments", "freightCost"] },
      customers: { dimensions: ["segment"], measures: [] },
    });
    expect(JSON.stringify(record).length).toBeLessThan(1_024);
    expect(visibleFieldsOf(shipments, datasets, record.datasets)).toEqual(
      visibleFieldsOf(shipments, datasets, permission),
    );
  });

  it("keeps a target outside the permission set absent, so its join stays hidden", () => {
    const record = fieldVisibilityFor(shipments, datasets, { shipments: everything });
    expect(Object.keys(record.datasets)).toEqual(["shipments"]);
    expect(visibleFieldsOf(shipments, datasets, record.datasets)?.relationships.size).toBe(0);
  });
});
