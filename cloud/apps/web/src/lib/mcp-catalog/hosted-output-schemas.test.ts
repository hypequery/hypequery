import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { buildProtocolDatasetContract, dataset, dimension, measure } from "@hypequery/datasets";
import { describe, expect, it, vi } from "vitest";
import type { MCPToolExecutor } from "@hypequery/mcp";
import { withCustomerContext } from "./customer-context";
import { createAuthorizedDiscoveryExecutor } from "./discovery";
import { createRemoteMcpExecutor } from "../mcp/execution";
import { handleMcpGatewayRequest } from "../mcp/gateway";
import { NOT_A_MEMBER } from "@/lib/dataset-access/member";

const ENDPOINT = "https://cloud.example.com/api/gateway/acme/mcp";
const REVISION = "a".repeat(64);

const Orders = dataset("orders", {
  source: "analytics.orders",
  dimensions: { status: dimension.string() },
  measures: { revenue: measure.sum("status") },
});

function deployment() {
  const contract = {
    ...buildProtocolDatasetContract(
      Orders as never,
      {
        endpoint: {
          path: "/api/datasets/orders/query",
          access: { kind: "authenticated", roles: [], scopes: [] },
          tenant: { kind: "not-required" },
        },
      } as never,
    ),
  };
  delete (contract as { metrics?: unknown }).metrics;
  return { kind: "hypequery-deployment" as const, version: 2 as const, datasets: [contract] };
}

const pool = {
  name: "default",
  url: new URL("https://executor.internal"),
  token: "executor-token-that-is-long-enough-to-pass",
};

/** The hosted path as an agent meets it: real SDK client, gateway, catalog and execution. */
async function connect(
  acquire: () => Promise<unknown>,
  wrap: (discovery: MCPToolExecutor) => MCPToolExecutor = (discovery) => discovery,
) {
  const discovery = wrap(
    createAuthorizedDiscoveryExecutor(
      {
        activationRevision: REVISION,
        releaseIdentity: "b".repeat(64),
        deployment: deployment() as never,
      },
      {
        principal: { subject: "subject", roles: [], scopes: [] },
      },
    ),
  );
  const executor = createRemoteMcpExecutor(
    discovery,
    {
      activationRevision: REVISION,
      principal: { subject: "credential", roles: [], scopes: ["mcp:invoke"] },
      limiterIdentity: "credential:project-1:credential",
      datasetAccess: NOT_A_MEMBER,
      projectId: "project-1",
      limiter: { acquire: acquire as never },
    },
    {
      pool,
      fetch: vi.fn(async () =>
        Response.json({
          ok: true,
          result: {
            kind: "hypequery-semantic-invocation-result",
            version: 1,
            activationRevision: REVISION,
            data: [{ status: "paid", revenue: 100 }],
            meta: { rowCount: 1, pagination: { limit: 100, offset: 0, hasMore: false } },
          },
        }),
      ) as never,
    },
  );
  const client = new Client({ name: "agent", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(ENDPOINT), {
      fetch: async (url, init) =>
        handleMcpGatewayRequest(new Request(url, init as RequestInit), {
          createExecutor: () => executor,
        }),
    }),
  );
  // The SDK checks results against the output schemas it listed.
  await client.listTools();
  return client;
}

const QUERY = { name: "query_dataset", arguments: { dataset: "orders", measures: ["revenue"] } };

describe("hosted results and errors match Core's published output schema", () => {
  it("accepts a successful query, which carries no cache outcome", async () => {
    const client = await connect(async () => ({ allowed: true, release: () => undefined }));
    const result = await client.callTool(QUERY);

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      data: [{ status: "paid" }],
      meta: { rowCount: 1 },
    });
    await client.close();
  });

  it("delivers the retry advice on a refusal in Core's error envelope", async () => {
    const client = await connect(async () => ({ allowed: false, retryAfterSeconds: 7 }));
    const result = await client.callTool(QUERY);

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: "MCP_RATE_LIMITED",
        category: "budget",
        retryable: true,
        retryAfterSeconds: 7,
        message: expect.stringContaining("Retry after 7 seconds."),
      },
    });
    await client.close();
  });

  it("advertises having and timezone, and runs a query that uses them", async () => {
    const client = await connect(async () => ({ allowed: true, release: () => undefined }));
    const { tools } = await client.listTools();
    const schema = JSON.stringify(tools.find((tool) => tool.name === "query_dataset")!.inputSchema);
    expect(schema).toContain('"having"');
    expect(schema).toContain('"timezone"');

    const result = await client.callTool({
      ...QUERY,
      arguments: {
        ...QUERY.arguments,
        having: [{ measure: "revenue", operator: "gt", value: 1 }],
        timezone: "Europe/Madrid",
      },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ data: [{ status: "paid", revenue: 100 }] });
    await client.close();
  });

  it("accepts list_datasets with a customer's context", async () => {
    const context = "All customers:\nWeeks start Monday.\n\nThis customer:\nFY ends June.";
    const client = await connect(
      async () => ({ allowed: true, release: () => undefined }),
      (discovery) => withCustomerContext(discovery, async () => context),
    );
    const result = await client.callTool({ name: "list_datasets", arguments: {} });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ total: 1, customerContext: context });
    await client.close();
  });

  it("would refuse the field without the schema change, which is why it is advertised", async () => {
    const unadvertised = (discovery: MCPToolExecutor): MCPToolExecutor => ({
      ...discovery,
      async callTool(name, args, signal) {
        const result = await discovery.callTool(name, args, signal);
        const value = { ...(result.structuredContent as object), customerContext: "x" };
        return { ...result, structuredContent: value };
      },
    });
    const client = await connect(
      async () => ({ allowed: true, release: () => undefined }),
      unadvertised,
    );
    await expect(client.callTool({ name: "list_datasets", arguments: {} })).rejects.toThrow();
    await client.close();
  });
});
