import {
  createRemoteToolsClient,
  mintAgentToken,
  type HypequeryToolsClient,
} from "@hypequery/agent";
import { hypequeryTools as anthropicTools } from "@hypequery/agent/anthropic";
import { hypequeryTools as aiSdkTools } from "@hypequery/agent/ai-sdk";
import { buildProtocolDatasetContract, dataset, dimension, measure } from "@hypequery/datasets";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  generateSigningKey,
  managedPrivateKeyJson,
  signingKeyAudience,
  verifySigningKeyJwt,
} from "@/lib/signing-keys/verify";
import { createAuthorizedDiscoveryExecutor } from "@/lib/mcp-catalog/discovery";
import { createRemoteMcpExecutor } from "./execution";
import { handleMcpGatewayRequest } from "./gateway";
import { NOT_A_MEMBER } from "@/lib/dataset-access/member";

/**
 * The app's tenant MCP as the published agent SDK meets it (`@hypequery/agent`:
 * the client behind the AI SDK, Anthropic and OpenAI Agents adapters; Python
 * `hypequery.agent` speaks the same protocol). A token minted locally from a
 * the app's signing key is checked by the app's verifier on every request, then the
 * real gateway, catalog and execution answer.
 */

const PROJECT = "acme:analytics";
const ORIGIN = "https://acme-analytics.hypequery.app";
const REVISION = "a".repeat(64);

const BUSINESS_CONTEXT = {
  kind: "hypequery-business-context" as const,
  version: 1 as const,
  summary: "Acme sells refurbished laptops to schools.",
  kpis: [{ name: "Revenue", definition: "Paid order value, before refunds." }],
};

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

const signingKey = generateSigningKey();
const keyJson = JSON.stringify(
  managedPrivateKeyJson(signingKey.privateJwk, { protocolName: PROJECT, endpointOrigin: ORIGIN }),
);

const executorFetch = vi.fn(async () =>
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
);

/** The app's gateway behind a fetch, refusing any token the app's verifier would. */
function cloudFetch(acquire: () => Promise<unknown> = async () => ({ allowed: true })) {
  const verified: unknown[] = [];
  const discovery = createAuthorizedDiscoveryExecutor(
    {
      activationRevision: REVISION,
      releaseIdentity: "b".repeat(64),
      deployment: deployment() as never,
      businessContext: BUSINESS_CONTEXT,
    },
    {
      principal: { subject: "embed:credential:user-17", roles: [], scopes: [] },
      tenantId: "northwind",
    },
  );
  const executor = createRemoteMcpExecutor(
    discovery,
    {
      activationRevision: REVISION,
      principal: { subject: "embed:credential:user-17", roles: [], scopes: [] },
      limiterIdentity: "embed:project-1:credential:user-17",
      datasetAccess: NOT_A_MEMBER,
      projectId: "project-1",
      tenantId: "northwind",
      limiter: {
        acquire: async () => {
          const decision = (await acquire()) as Record<string, unknown>;
          return decision.allowed ? { release: () => undefined, ...decision } : decision;
        },
      } as never,
    },
    {
      pool: {
        name: "default",
        url: new URL("https://executor.internal"),
        token: "executor-token-that-is-long-enough-to-pass",
      },
      fetch: executorFetch as never,
    },
  );
  const fetch = async (url: string | URL, init?: RequestInit) => {
    const request = new Request(url, init);
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    const claims = await verifySigningKeyJwt(token, signingKey, signingKeyAudience(PROJECT));
    if (!claims) return new Response(null, { status: 401 });
    verified.push(claims);
    return handleMcpGatewayRequest(request, { createExecutor: () => executor });
  };
  return { fetch, verified };
}

async function mint() {
  return mintAgentToken({
    signingKey: keyJson,
    tenant: "northwind",
    subject: "user-17",
    permissionSet: "analyst",
  });
}

const clients: HypequeryToolsClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

describe("@hypequery/agent against the app's tenant MCP", () => {
  it("mints, from the key JSON the app shows once, a token the app's verifier accepts", async () => {
    const { token, mcpUrl } = await mint();

    expect(mcpUrl).toBe(`${ORIGIN}/mcp`);
    await expect(
      verifySigningKeyJwt(token, signingKey, signingKeyAudience(PROJECT)),
    ).resolves.toMatchObject({ subject: "user-17", tenantId: "northwind" });
    // Bound to its project: another project's audience refuses it.
    await expect(
      verifySigningKeyJwt(token, signingKey, signingKeyAudience("acme:other")),
    ).resolves.toBeNull();
  });

  it("lists, describes and queries through the remote client", async () => {
    const { token, mcpUrl } = await mint();
    const cloud = cloudFetch();
    const client = createRemoteToolsClient({ url: mcpUrl, token, fetch: cloud.fetch });
    clients.push(client);

    const tools = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual([
      "list_datasets",
      "get_dataset_schema",
      "query_dataset",
    ]);

    // The release published business context, but this token is a customer's
    // (tenant-scoped): business context is for internal callers only.
    const listed = await client.callTool("list_datasets", {});
    expect(listed).toMatchObject({
      ok: true,
      requestId: expect.any(String),
      data: { datasets: [{ name: "orders" }] },
    });
    expect(JSON.stringify(listed)).not.toContain(BUSINESS_CONTEXT.summary);
    expect(
      JSON.stringify(await client.callTool("get_business_context", {}).catch((e) => e)),
    ).not.toContain(BUSINESS_CONTEXT.summary);
    await expect(
      client.callTool("query_dataset", { dataset: "orders", measures: ["revenue"] }),
    ).resolves.toMatchObject({
      ok: true,
      requestId: expect.any(String),
      data: { data: [{ status: "paid", revenue: 100 }] },
    });
    expect(cloud.verified.length).toBeGreaterThan(0);
  });

  it("surfaces a rate limit as Core's structured, retryable error", async () => {
    const { token, mcpUrl } = await mint();
    const cloud = cloudFetch(async () => ({ allowed: false, retryAfterSeconds: 7 }));
    const client = createRemoteToolsClient({ url: mcpUrl, token, fetch: cloud.fetch });
    clients.push(client);

    await expect(
      client.callTool("query_dataset", { dataset: "orders", measures: ["revenue"] }),
    ).resolves.toMatchObject({
      ok: false,
      requestId: expect.any(String),
      error: {
        code: "MCP_RATE_LIMITED",
        category: "budget",
        retryable: true,
        retryAfterSeconds: 7,
      },
    });
  });

  it("refuses a token signed by another key", async () => {
    const other = generateSigningKey();
    const { token, mcpUrl } = await mintAgentToken({
      signingKey: JSON.stringify(
        managedPrivateKeyJson(other.privateJwk, { protocolName: PROJECT, endpointOrigin: ORIGIN }),
      ),
      tenant: "northwind",
      subject: "user-17",
      permissionSet: "analyst",
    });
    const client = createRemoteToolsClient({ url: mcpUrl, token, fetch: cloudFetch().fetch });
    clients.push(client);

    await expect(client.listTools()).rejects.toMatchObject({ code: "MCP_UNAUTHORIZED" });
  });

  it("gives the Vercel AI SDK and Anthropic SDK adapters the same tools", async () => {
    const { token, mcpUrl } = await mint();

    const ai = await aiSdkTools({ url: mcpUrl, token, fetch: cloudFetch().fetch });
    expect(Object.keys(ai)).toEqual(["list_datasets", "get_dataset_schema", "query_dataset"]);
    const output = await ai.query_dataset!.execute!({ dataset: "orders", measures: ["revenue"] }, {
      toolCallId: "call-1",
      messages: [],
    } as never);
    expect(output).toMatchObject({ data: [{ status: "paid", revenue: 100 }] });

    const anthropic = await anthropicTools({ url: mcpUrl, token, fetch: cloudFetch().fetch });
    const definitions = anthropic.tools;
    expect(definitions.map((tool) => tool.name)).not.toContain("get_business_context");
    // Model APIs refuse a top-level union in a tool's input schema.
    const query = definitions.find((tool) => tool.name === "query_dataset");
    expect(query?.input_schema).not.toHaveProperty("anyOf");
  });
});
