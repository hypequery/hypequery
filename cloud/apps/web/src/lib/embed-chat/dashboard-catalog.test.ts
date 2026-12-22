import { describe, expect, it } from "vitest";
import type { AgentSafeCatalog } from "@hypequery/datasets";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { endUserDashboardCatalog } from "./dashboard-catalog";

const dimension = (name: string, type = "string") => ({
  name,
  type,
  // Every contract dimension has a source; Core's relationship-measure rule reads it.
  source: { kind: "column", column: name },
  filterable: true,
  groupable: true,
});

const deployment = {
  datasets: [
    {
      name: "order_items",
      endpoint: { path: "/api/order_items" },
      dimensions: [dimension("sku")],
      measures: [{ name: "items", aggregation: "count", filters: [] }],
      filters: [],
      relationships: [
        { name: "customer", target: "customers", queryable: true },
        { name: "product", target: "products", queryable: true },
      ],
    },
    {
      name: "customers",
      endpoint: { path: "/api/customers" },
      dimensions: [dimension("segment"), dimension("region")],
      measures: [],
      filters: [],
      relationships: [],
    },
    {
      name: "products",
      endpoint: { path: "/api/products" },
      dimensions: [dimension("launchedAt", "timestamp")],
      measures: [],
      filters: [],
      relationships: [],
    },
  ],
} as unknown as ProtocolDeploymentContract;

const shownDataset = (
  name: string,
  dimensions: string[],
  relationships: { name: string; target: string; fields: string[] }[] = [],
) => {
  const source = deployment.datasets.find((dataset) => String(dataset.name) === name)!;
  return {
    name,
    description: name,
    timeDimension: null,
    dimensions: source.dimensions
      .filter((field) => dimensions.includes(String(field.name)))
      .map((field) => ({
        name: String(field.name),
        type: field.type,
        filterable: true,
        groupable: true,
      })),
    measures: source.measures.map((measure) => ({ name: String(measure.name) })),
    metrics: [],
    filters: [],
    relationships,
    limits: {},
  };
};

// The end user sees `customer.segment` but not `customer.region`.
const catalog = {
  datasets: [
    shownDataset(
      "order_items",
      ["sku"],
      [
        { name: "customer", target: "customers", fields: ["segment"] },
        { name: "product", target: "products", fields: ["launchedAt"] },
      ],
    ),
    shownDataset("customers", ["segment"]),
    shownDataset("products", ["launchedAt"]),
  ],
} as unknown as AgentSafeCatalog;

const orderItems = () => {
  const { fields, filters } = endUserDashboardCatalog(deployment, catalog);
  return {
    fields: fields.find((entry) => entry.dataset === "order_items")!,
    filters: filters.find((entry) => entry.dataset === "order_items")!,
  };
};

describe("the end user's dashboard catalog", () => {
  it("keeps a joined filter whose relationship field the catalog shows, and drops a hidden one", () => {
    const { fields, filters } = orderItems();
    expect(fields.filters).toContain("customer.segment");
    expect(fields.filters).not.toContain("customer.region");
    const segment = filters.filters.find((option) => option.name === "customer.segment");
    expect(segment).toMatchObject({ type: "string", field: "customer.segment" });
    expect(filters.filters.map((option) => option.name)).not.toContain("customer.region");
    expect(JSON.stringify({ fields, filters })).not.toContain("customer.region");
  });

  it("never bounds the date range by a joined dataset's timestamp", () => {
    const { filters } = orderItems();
    // The joined timestamp is offered as a bounded filter, but it isn't the dashboard's date.
    expect(
      filters.filters.find((option) => option.name === "product.launchedAt")?.operators,
    ).toEqual(expect.arrayContaining(["gte", "lt"]));
    expect(filters.dateFilter).toBeNull();
  });

  it("keeps the segments and time fields the end user's catalog shows", () => {
    const deployment3 = {
      datasets: [
        {
          name: "subscriptions",
          endpoint: { path: "/api/subscriptions" },
          timeField: "startedAt",
          dimensions: [
            dimension("plan"),
            dimension("startedAt", "timestamp"),
            dimension("renewedAt", "timestamp"),
            dimension("cancelledAt", "timestamp"),
          ],
          measures: [{ name: "subscriptions", aggregation: "count", filters: [] }],
          allowedFilters: [],
          relationships: [],
          segments: [
            { name: "enterprise", label: "Enterprise", predicate: {} },
            { name: "internal", predicate: {} },
          ],
          alternateTimeFields: ["renewedAt", "cancelledAt"],
        },
      ],
    } as unknown as ProtocolDeploymentContract;
    const shown = (timeDimension: string | null, dimensions: string[]) =>
      ({
        datasets: [
          {
            name: "subscriptions",
            description: "",
            timeDimension,
            dimensions: dimensions.map((name) => ({
              name,
              type: "string",
              filterable: true,
              groupable: true,
            })),
            measures: [{ name: "subscriptions" }],
            metrics: [],
            filters: [],
            segments: [{ name: "enterprise", label: "Enterprise" }],
            relationships: [],
            limits: {},
          },
        ],
      }) as unknown as AgentSafeCatalog;

    const [entry] = endUserDashboardCatalog(
      deployment3,
      shown("startedAt", ["plan", "startedAt", "renewedAt"]),
    ).fields;
    // The hidden segment and the hidden alternate are absent, never marked.
    expect(entry!.segments).toEqual([{ name: "enterprise", label: "Enterprise" }]);
    expect(entry!.timeKeys?.map((key) => key.name)).toEqual(["startedAt", "renewedAt"]);
    // With only the time field left, or no time field shown, there is nothing to choose.
    const [one] = endUserDashboardCatalog(deployment3, shown("startedAt", ["plan"])).fields;
    expect(one).not.toHaveProperty("timeKeys");
    const [none] = endUserDashboardCatalog(deployment3, shown(null, ["renewedAt"])).fields;
    expect(none).not.toHaveProperty("timeKeys");
  });

  it("offers a measure through a relationship only when the catalog shows the join and the measure", () => {
    const joins = {
      datasets: [
        {
          name: "orders",
          endpoint: { path: "/api/orders" },
          dimensions: [dimension("status")],
          measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
          filters: [],
          relationships: [
            { name: "customer", kind: "belongsTo", target: "customers", queryable: true },
            { name: "store", kind: "belongsTo", target: "stores", queryable: true },
          ],
        },
        {
          name: "customers",
          endpoint: { path: "/api/customers" },
          dimensions: [dimension("segment")],
          measures: [
            { name: "customerCount", aggregation: "countDistinct", field: "id", filters: [] },
            { name: "firstOrder", aggregation: "min", field: "createdAt", filters: [] },
          ],
          filters: [],
          relationships: [],
        },
        {
          name: "stores",
          endpoint: { path: "/api/stores" },
          dimensions: [dimension("city")],
          measures: [
            { name: "storeCount", aggregation: "countDistinct", field: "id", filters: [] },
          ],
          filters: [],
          relationships: [],
        },
      ],
    } as unknown as ProtocolDeploymentContract;
    const shown = (
      name: string,
      dimensions: string[],
      measures: string[],
      relationships: { name: string; target: string; fields: string[] }[] = [],
    ) => ({
      name,
      description: name,
      timeDimension: null,
      dimensions: dimensions.map((field) => ({
        name: field,
        type: "string",
        filterable: true,
        groupable: true,
      })),
      measures: measures.map((measure) => ({ name: measure })),
      metrics: [],
      filters: [],
      relationships,
      limits: {},
    });
    const endUser = {
      datasets: [
        // The store join shows no field, so the catalog doesn't list it.
        shown(
          "orders",
          ["status"],
          ["revenue"],
          [{ name: "customer", target: "customers", fields: ["segment"] }],
        ),
        // `firstOrder` is hidden from this end user.
        shown("customers", ["segment"], ["customerCount"]),
        shown("stores", ["city"], ["storeCount"]),
      ],
    } as unknown as AgentSafeCatalog;
    const orders = (options?: { joinedMeasures: boolean }) =>
      endUserDashboardCatalog(joins, endUser, options).fields.find(
        (entry) => entry.dataset === "orders",
      )!;
    expect(orders({ joinedMeasures: true }).measures).toEqual([
      { name: "revenue", label: "revenue", aggregation: "sum" },
      { name: "customer.customerCount", label: "customerCount (customer)", joined: true },
    ]);
    // Published runs them by default; switched off, none.
    expect(orders().measures).toEqual(orders({ joinedMeasures: true }).measures);
    expect(orders({ joinedMeasures: false }).measures.map((measure) => measure.name)).toEqual([
      "revenue",
    ]);
  });
});
