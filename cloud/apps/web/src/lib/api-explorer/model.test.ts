import {
  CONTRACT_V2_FIXTURE,
  CONTRACT_V3_FIXTURE,
} from "@/lib/datasets/contract-versions.fixtures";
import { createCloudGatewayRegistry } from "@/lib/endpoints/gateway-contract";
import { parseProtocolIdentifier, validateProtocolSchema } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";

import type { CloudGatewayRegistryEndpoint } from "@/lib/endpoints/gateway-contract";
import {
  createCurlSample,
  createEndpointInputExample,
  createReactSample,
  createSchemaExample,
  createTypeScriptSample,
  datasetQueryCapabilities,
  executionPath,
  schemaToTypeScript,
} from "./model";
import { HYPEQUERY_CLI_COMMAND } from "@/lib/code/cli";

const inputSchema = validateProtocolSchema({
  kind: "object",
  properties: {
    limit: {
      kind: "integer",
      minimum: 1,
      default: 25,
      description: "Maximum rows to return.",
    },
    status: {
      kind: "enum",
      values: ["paid", "refunded"],
    },
  },
  required: ["status"],
  unknownProperties: "reject",
});

const endpointName = parseProtocolIdentifier("recentOrders");
const endpoint: CloudGatewayRegistryEndpoint = {
  key: `dataset:${endpointName}`,
  name: endpointName,
  summary: `Query the ${endpointName} dataset`,
  description: "Select from 1 dimensions, 0 measures, and 0 filters declared by this dataset.",
  path: "/api/analytics/orders",
  method: "POST",
  tags: ["datasets"],
  hasInput: true,
  hasTenant: true,
  requiresAuth: true,
  requiredRoles: ["analyst"],
  requiredScopes: ["orders:read"],
  visibility: "private",
  executable: false,
  unavailable: "execution-unavailable",
  requiresGatewayCredential: true,
  responseFields: [{ name: "orderId", type: "string" }],
  inputSchema,
  outputSchema: validateProtocolSchema({
    kind: "array",
    items: {
      kind: "object",
      properties: { id: { kind: "string" } },
      required: ["id"],
      unknownProperties: "reject",
    },
  }),
};

describe("API explorer model", () => {
  it("creates a valid starting value from required fields and defaults", () => {
    expect(createSchemaExample(inputSchema)).toEqual({
      status: "paid",
      limit: 25,
    });
  });

  it("renders protocol schemas as readable TypeScript", () => {
    expect(schemaToTypeScript(inputSchema)).toBe(`{
  /** Maximum rows to return. */
  limit?: number;
  status: "paid" | "refunded";
}`);
  });

  it("joins gateway and declared endpoint paths safely", () => {
    expect(executionPath("/api/gateway/acme/prod/execute/", "/api/orders")).toBe(
      "/api/gateway/acme/prod/execute/api/orders",
    );
  });

  it("generates executable server and curl examples", () => {
    const basePath = "/api/gateway/acme/prod/execute";
    const typescript = createTypeScriptSample(endpoint, basePath);
    const curl = createCurlSample(endpoint, basePath);

    expect(typescript).toContain('"/api/gateway/acme/prod/execute/api/analytics/orders"');
    expect(typescript).toContain('"x-hypequery-tenant-id": "tenant_123"');
    expect(typescript).toContain("const data = (await response.json()) as RecentOrdersResponse");
    expect(typescript).toContain('method: "POST"');
    expect(typescript).toContain("body: JSON.stringify(");
    expect(typescript).not.toContain("Object.entries");
    expect(curl).toContain(
      "${HYPEQUERY_CLOUD_URL}/api/gateway/acme/prod/execute/api/analytics/orders",
    );
    expect(curl).toContain("x-hypequery-tenant-id: tenant_123");
    expect(curl).not.toContain("\\n+");
  });

  it("calls the project's own address when it has one, as the CLI prints it", () => {
    const basePath = "/api/gateway/acme/prod/execute";
    const origin = "https://acme.hypequery.app";

    expect(createTypeScriptSample(endpoint, basePath, origin)).toContain(
      'const url = "https://acme.hypequery.app/api/analytics/orders";',
    );
    const curl = createCurlSample(endpoint, basePath, origin);
    expect(curl).toContain('"https://acme.hypequery.app/api/analytics/orders"');
    expect(curl).not.toContain("HYPEQUERY_CLOUD_URL");

    // A path the customer origin reserves keeps the gateway path.
    const mcp = { ...endpoint, path: "/mcp" };
    expect(createCurlSample(mcp, basePath, origin)).toContain(
      "${HYPEQUERY_CLOUD_URL}/api/gateway/acme/prod/execute/mcp",
    );
  });

  it("generates a provider-based React SDK example", () => {
    const react = createReactSample(endpoint);

    expect(react).toContain('from "@hypequery/react"');
    expect(react).toContain(`${HYPEQUERY_CLI_COMMAND} generate:client --cloud`);
    expect(react).toContain("createHypequeryClient<ClientApi>");
    expect(react).toContain("<HypequeryProvider key={userId} client={client}>");
    expect(react).toContain('return useQuery("dataset:recentOrders", input)');
    // Routes and types come from the generated client, never a proxy or hand-written config.
    expect(react).not.toMatch(/baseUrl: "\/|path: "|method: "|AnalyticsApi/);
    expect(react).not.toContain("process.env.HYPEQUERY_API_KEY");
    expect(react).not.toContain("fetch(");
  });

  it("does not invent TypeScript aliases for untyped endpoints", () => {
    const untyped = createTypeScriptSample(
      {
        ...endpoint,
        key: `dataset:${parseProtocolIdentifier("greeting")}`,
        name: parseProtocolIdentifier("greeting"),
        summary: `Query the ${parseProtocolIdentifier("greeting")} dataset`,
        hasTenant: false,
        requiresAuth: false,
        requiredRoles: undefined,
        requiredScopes: undefined,
        inputSchema: validateProtocolSchema({ kind: "any" }),
        outputSchema: validateProtocolSchema({ kind: "any" }),
      },
      "/api/gateway/acme/prod/execute",
    );

    expect(untyped).not.toContain("type GreetingInput = unknown");
    expect(untyped).not.toContain("type GreetingResponse = unknown");
    expect(untyped).not.toContain("Object.entries");
    expect(untyped).toContain("const data = await response.json();");
  });

  it("extracts every dataset dimension, measure, filter, and operator", () => {
    const schema = validateProtocolSchema({
      kind: "object",
      properties: {
        dimensions: {
          kind: "array",
          items: { kind: "enum", values: ["status", "createdAt"] },
        },
        measures: {
          kind: "array",
          items: { kind: "enum", values: ["revenue", "orderCount"] },
        },
        filters: {
          kind: "array",
          items: {
            kind: "union",
            variants: [
              {
                kind: "object",
                properties: {
                  field: { kind: "literal", value: "status" },
                  operator: { kind: "enum", values: ["eq", "neq", "in"] },
                  value: { kind: "any" },
                },
                required: ["field", "operator", "value"],
                unknownProperties: "reject",
              },
              {
                kind: "object",
                properties: {
                  field: { kind: "literal", value: "createdAt" },
                  operator: { kind: "enum", values: ["gte", "lte", "between"] },
                  value: { kind: "any" },
                },
                required: ["field", "operator", "value"],
                unknownProperties: "reject",
              },
            ],
          },
        },
      },
      required: [],
      unknownProperties: "reject",
    });

    expect(datasetQueryCapabilities(schema)).toEqual({
      dimensions: ["status", "createdAt"],
      measures: ["revenue", "orderCount"],
      filters: [
        { field: "status", operators: ["eq", "neq", "in"] },
        { field: "createdAt", operators: ["gte", "lte", "between"] },
      ],
      segments: [],
      timeKeys: [],
      grains: [],
    });

    expect(
      createEndpointInputExample({
        ...endpoint,
        key: `dataset:${parseProtocolIdentifier("ordersDataset")}`,
        name: parseProtocolIdentifier("ordersDataset"),
        summary: `Query the ${parseProtocolIdentifier("ordersDataset")} dataset`,
        tags: ["datasets"],
        inputSchema: schema,
      }),
    ).toEqual({ dimensions: [], measures: ["revenue"], filters: [] });
  });

  it.each([
    ["contract 2", CONTRACT_V2_FIXTURE, [], []],
    ["contract 3", CONTRACT_V3_FIXTURE, ["enterprise"], ["createdAt", "shippedAt"]],
  ] as const)(
    "reads a %s registry endpoint's filters, segments, time keys and grains",
    (_, deployment, segments, timeKeys) => {
      const [orders] = createCloudGatewayRegistry({
        target: { project: "acme", environment: "production" },
        deployment,
        executionAvailable: true,
      }).endpoints;
      const capabilities = datasetQueryCapabilities(orders!.inputSchema);
      expect(capabilities).toMatchObject({
        filters: [
          { field: "status", operators: ["eq", "in"] },
          // `inDateRange` on the time key joins its comparison operators.
          { field: "createdAt", operators: ["gte", "lt", "between", "inDateRange"] },
        ],
        segments,
        timeKeys,
        grains: ["minute", "hour", "day", "week", "month", "quarter", "year"],
      });
      // The playground's starting input is the same on both versions.
      expect(createEndpointInputExample(orders!)).toEqual({
        dimensions: [],
        measures: [capabilities!.measures[0]],
        filters: [],
      });
    },
  );
});
