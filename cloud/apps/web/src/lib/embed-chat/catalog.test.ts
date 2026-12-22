import { describe, expect, it, vi } from "vitest";

vi.mock("@hypequery/deployment", () => ({
  projectAuthorizedDeploymentContract: vi.fn(() => ({
    contract: {},
    queryable: ["shipments", "customers", "invoices"],
  })),
}));
vi.mock("@hypequery/datasets", () => ({
  projectAgentSafeCatalog: vi.fn(() => ({
    datasets: [
      {
        name: "shipments",
        timeDimension: "shippedAt",
        dimensions: [{ name: "carrier" }, { name: "accountId" }, { name: "shippedAt" }],
        measures: [{ name: "shipments" }, { name: "freightCost" }],
        filters: [{ name: "accountId" }],
        relationships: [
          { name: "customer", target: "customers", fields: ["segment", "creditLimit"] },
        ],
      },
      {
        name: "customers",
        dimensions: [{ name: "segment" }],
        measures: [],
        filters: [],
        relationships: [],
      },
      { name: "invoices", dimensions: [], measures: [], filters: [], relationships: [] },
    ],
  })),
}));

import { projectAuthorizedDeploymentContract } from "@hypequery/deployment";
import { projectAgentSafeCatalog } from "@hypequery/datasets";
import { embedChatCatalog } from "./catalog";

const dimension = (name: string) => ({
  name,
  type: "string",
  source: { kind: "column", column: name },
  filterable: true,
  groupable: true,
});
const deployment = {
  datasets: [
    {
      name: "shipments",
      timeField: "shippedAt",
      dimensions: ["carrier", "accountId", "shippedAt"].map(dimension),
      measures: [{ name: "shipments" }, { name: "freightCost" }],
      filters: [{ name: "accountId", field: "accountId" }],
      relationships: [{ name: "customer", target: "customers", from: "accountId" }],
    },
    {
      name: "customers",
      dimensions: ["segment", "creditLimit"].map(dimension),
      measures: [],
      filters: [],
      relationships: [],
    },
    { name: "invoices", dimensions: [], measures: [], filters: [], relationships: [] },
  ],
} as never;

describe("embedded chat catalog", () => {
  it("lists only the permission set's datasets and fields, and joins it allows", () => {
    const catalog = embedChatCatalog(
      deployment,
      { subject: "s", roles: [], scopes: [] },
      {
        shipments: { dimensions: ["carrier", "accountId"], measures: ["shipments"] },
        customers: { dimensions: ["segment"], measures: [] },
      },
    );
    expect(catalog.datasets.map((dataset) => dataset.name)).toEqual(["shipments", "customers"]);
    const shipments = catalog.datasets[0]!;
    expect(shipments.dimensions.map((d) => d.name)).toEqual(["carrier", "accountId"]);
    expect(shipments.measures.map((m) => m.name)).toEqual(["shipments"]);
    expect(shipments.timeDimension).toBeNull();
    expect(shipments.relationships).toEqual([
      { name: "customer", target: "customers", fields: ["segment"] },
    ]);
    expect(JSON.stringify(catalog)).not.toContain("freightCost");
    expect(JSON.stringify(catalog)).not.toContain("creditLimit");
  });

  it("leaves out measures through a relationship when the executor can't run them", () => {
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
    };
    const buyers = {
      name: "buyers",
      dimensions: ["id"].map(dimension),
      measures: [{ name: "buyerCount", aggregation: "countDistinct", field: "id", filters: [] }],
      filters: [],
      relationships: [],
    };
    const projected = {
      datasets: [
        {
          name: "orders",
          timeDimension: null,
          dimensions: [{ name: "status" }, { name: "customerId" }],
          measures: [{ name: "revenue" }, { name: "customer.buyerCount" }],
          filters: [],
          relationships: [],
        },
      ],
    };
    const permission = {
      orders: { dimensions: "*", measures: "*" },
      buyers: { dimensions: [], measures: ["buyerCount"] },
    } as const;
    const measures = (relationshipMeasures?: boolean) => {
      vi.mocked(projectAuthorizedDeploymentContract).mockReturnValueOnce({
        contract: {},
        queryable: ["orders"],
      } as never);
      vi.mocked(projectAgentSafeCatalog).mockReturnValueOnce(projected as never);
      return embedChatCatalog(
        { datasets: [orders, buyers] } as never,
        { subject: "s", roles: [], scopes: [] },
        permission as never,
        relationshipMeasures === undefined ? undefined : { relationshipMeasures },
      ).datasets[0]!.measures.map((measure) => measure.name);
    };
    expect(measures()).toEqual(["revenue", "customer.buyerCount"]);
    expect(measures(true)).toEqual(["revenue", "customer.buyerCount"]);
    expect(measures(false)).toEqual(["revenue"]);
  });
});
