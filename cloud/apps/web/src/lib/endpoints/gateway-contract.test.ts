import { validateProtocolDeploymentContract } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import {
  createCloudGatewayMeta,
  createCloudGatewayRegistry,
  serializeCloudGatewayRegistry,
} from "./gateway-contract";

const target = Object.freeze({
  project: "acme:analytics",
  environment: "production",
});

function datasetDeployment(
  access: { kind: "public" } | { kind: "authenticated"; roles: string[]; scopes: string[] } = {
    kind: "public",
  },
) {
  return validateProtocolDeploymentContract({
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: "analytics.orders",
        tenant: { kind: "not-required" },
        timeField: "createdAt",
        dimensions: [
          {
            name: "status",
            type: "string",
            source: { kind: "column", column: "status" },
            filterable: true,
            groupable: true,
          },
          {
            name: "customerId",
            type: "string",
            source: { kind: "column", column: "customer_id" },
            filterable: true,
            groupable: false,
          },
          {
            name: "createdAt",
            type: "timestamp",
            source: { kind: "column", column: "created_at" },
            filterable: true,
            groupable: true,
          },
        ],
        measures: [
          {
            name: "revenue",
            aggregation: "sum",
            field: "amount",
            filters: [],
          },
          {
            name: "orderCount",
            aggregation: "count",
            field: "id",
            filters: [],
          },
        ],
        filters: [
          {
            name: "status",
            field: "status",
            operators: ["eq", "neq", "in"],
          },
          {
            name: "customerId",
            field: "customerId",
            operators: ["eq", "in"],
          },
        ],
        relationships: [],
        limits: {
          maxDimensions: 3,
          maxMeasures: 2,
          maxFilters: 4,
          maxResultSize: 500,
        },
        endpoint: {
          access,
          tenant: { kind: "not-required" },
          maxLimit: 250,
          path: "/api/analytics/datasets/orders/query",
        },
      },
    ],
  });
}

describe("Gateway contract", () => {
  it("advertises registry and bounded managed execution", () => {
    expect(
      createCloudGatewayMeta({
        target,
        clickHouseConnected: true,
        executionAvailable: true,
        snapshot: {
          activationRevision: "b".repeat(64),
          releaseIdentity: "c".repeat(64),
        },
      }),
    ).toEqual({
      contractVersion: "0.4",
      mode: "cloud",
      capabilities: ["registry", "execute"],
      project: { name: target.project },
      clickhouse: { connected: true },
      execution: {
        access: "organization-session-or-gateway-credential",
        available: true,
        routes: "declared-semantic",
        tenantHeader: "x-hypequery-tenant-id",
      },
      runtime: {
        status: "ready",
        activationRevision: "b".repeat(64),
        releaseIdentity: "c".repeat(64),
      },
    });
  });

  it("reports an inactive target without claiming runtime readiness", () => {
    expect(
      createCloudGatewayMeta({
        target,
        clickHouseConnected: false,
        executionAvailable: false,
      }).runtime,
    ).toEqual({ status: "no-active-release" });
  });

  it("does not advertise execution before the executor is configured", () => {
    const meta = createCloudGatewayMeta({
      target,
      clickHouseConnected: true,
      executionAvailable: false,
    });

    expect(meta.capabilities).toEqual(["registry"]);
    expect(meta.execution.available).toBe(false);
  });

  it("publishes every queryable dataset dimension, measure, and filter", () => {
    const registry = createCloudGatewayRegistry({
      target,
      deployment: datasetDeployment(),
      executionAvailable: true,
    });

    expect(registry.total).toBe(1);
    expect(registry.endpoints[0]).toMatchObject({
      key: "dataset:orders",
      name: "orders",
      method: "POST",
      path: "/api/analytics/datasets/orders/query",
      tags: ["datasets"],
      executable: true,
      inputSchema: {
        kind: "object",
        properties: {
          dimensions: {
            kind: "array",
            maxItems: 3,
            items: { kind: "enum", values: ["status", "createdAt"] },
          },
          measures: {
            kind: "array",
            maxItems: 2,
            items: { kind: "enum", values: ["revenue", "orderCount"] },
          },
          filters: {
            kind: "array",
            maxItems: 4,
            items: {
              kind: "union",
              // Each declared filter as {field, operator, value}, then the expression forms.
              variants: [
                {
                  kind: "object",
                  properties: {
                    field: { kind: "literal", value: "status" },
                    operator: { kind: "enum", values: ["eq", "neq", "in"] },
                  },
                },
                {
                  kind: "object",
                  properties: {
                    field: { kind: "literal", value: "customerId" },
                    operator: { kind: "enum", values: ["eq", "in"] },
                  },
                },
                { kind: "object", properties: { kind: { kind: "literal", value: "comparison" } } },
                { kind: "object", properties: { kind: { kind: "literal", value: "logical" } } },
              ],
            },
          },
          limit: { kind: "integer", minimum: 1, maximum: 250 },
          by: {
            kind: "enum",
            values: ["minute", "hour", "day", "week", "month", "quarter", "year"],
          },
        },
      },
    });
  });

  it("documents having on the dataset's measures and timezone, which REST accepts", () => {
    const registry = createCloudGatewayRegistry({
      target,
      deployment: datasetDeployment(),
      executionAvailable: true,
    });
    const measure = { kind: "enum", values: ["revenue", "orderCount"] };

    expect(registry.endpoints[0]?.inputSchema).toMatchObject({
      unknownProperties: "reject",
      properties: {
        having: {
          kind: "array",
          items: {
            kind: "union",
            variants: [
              {
                kind: "object",
                properties: {
                  measure,
                  operator: { values: ["eq", "neq", "gt", "gte", "lt", "lte"] },
                  value: { kind: "number" },
                },
                required: ["measure", "operator", "value"],
              },
              {
                properties: {
                  measure,
                  operator: { values: ["between"] },
                  value: { kind: "array", items: { kind: "number" }, minItems: 2, maxItems: 2 },
                },
              },
              {
                properties: {
                  measure,
                  operator: { values: ["in", "notIn"] },
                  value: { kind: "array", items: { kind: "number" }, minItems: 1 },
                },
              },
            ],
          },
        },
        timezone: { kind: "string", minLength: 1 },
      },
    });
  });

  it("keeps a published dataset visible when execution is unavailable", () => {
    const registry = createCloudGatewayRegistry({
      target,
      deployment: datasetDeployment(),
      executionAvailable: false,
    });

    expect(registry.endpoints).toEqual([
      expect.objectContaining({
        key: "dataset:orders",
        executable: false,
        unavailable: "execution-unavailable",
      }),
    ]);
  });

  it("reports the dataset endpoint's actual authorization policy", () => {
    const registry = createCloudGatewayRegistry({
      target,
      deployment: datasetDeployment({
        kind: "authenticated",
        roles: ["analyst"],
        scopes: ["orders:read"],
      }),
      executionAvailable: true,
    });

    expect(registry.endpoints[0]).toMatchObject({
      key: "dataset:orders",
      executable: true,
      requiresAuth: true,
      requiresGatewayCredential: true,
      requiredRoles: ["analyst"],
      requiredScopes: ["orders:read"],
      visibility: "private",
    });
  });

  it("creates plain records for React client boundaries", () => {
    const registry = serializeCloudGatewayRegistry(
      createCloudGatewayRegistry({
        target,
        deployment: datasetDeployment(),
        executionAvailable: true,
      }),
    );

    expect(Object.getPrototypeOf(registry.endpoints[0]?.inputSchema)).toBe(Object.prototype);
    const output = registry.endpoints[0]?.outputSchema;
    expect(Object.getPrototypeOf(output)).toBe(Object.prototype);
  });
});
