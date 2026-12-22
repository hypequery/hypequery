import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { MCPToolExecutor } from "@hypequery/mcp";
import { describe, expect, it, vi } from "vitest";
import { createFixtureToolExecutor, MCP_GATEWAY_FIXTURE_TOOLS } from "./fixture-executor";
import { handleMcpGatewayRequest, type McpGatewayOptions } from "./gateway";

const ENDPOINT = "https://cloud.example.com/api/gateway/acme/mcp";

function post(body: unknown, init: RequestInit = {}): Request {
  const { headers, ...rest } = init;
  return new Request(ENDPOINT, {
    method: "POST",
    ...rest,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(headers as Record<string, string> | undefined),
    },
    body: JSON.stringify(body),
  });
}

function gateway(overrides: Partial<McpGatewayOptions> = {}) {
  return (request: Request) =>
    handleMcpGatewayRequest(request, {
      createExecutor: () => createFixtureToolExecutor(),
      ...overrides,
    });
}

/** Drives the real MCP SDK client at the handler, with no network in between. */
async function connectedClient(handle: (request: Request) => Promise<Response>) {
  const client = new Client({ name: "conformance", version: "0.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(ENDPOINT), {
      fetch: async (url, init) => handle(new Request(url, init as RequestInit)),
    }),
  );
  return client;
}

describe("MCP gateway transport", () => {
  it("completes the MCP lifecycle with a real client", async () => {
    const client = await connectedClient(gateway());

    // Connecting at all proves initialize and capability negotiation ran: the
    // SDK client refuses to return from connect() until the server answers.
    expect(client.getServerVersion()?.name).toBe("hypequery-mcp-server");
    // A project endpoint introduces itself as hypequery's.
    expect(client.getServerVersion()).toMatchObject({
      title: "hypequery",
      websiteUrl: "https://hypequery.com",
      description: expect.stringContaining("one project"),
    });
    expect(client.getServerCapabilities()).toEqual({ tools: {} });

    await client.close();
  });

  it("serves discovery through the transport-neutral core", async () => {
    const client = await connectedClient(gateway());

    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([...MCP_GATEWAY_FIXTURE_TOOLS]);
    // Nothing is bound yet, so a call must refuse rather than invent rows.
    const called = await client.callTool({ name: "list_datasets" });
    expect(called.isError).toBe(true);

    await client.close();
  });

  it("builds the executor once per request and never caches one across them", async () => {
    const createExecutor = vi.fn(() => createFixtureToolExecutor());
    const handle = gateway({ createExecutor });

    await handle(post({ jsonrpc: "2.0", id: 1, method: "ping" }));
    await handle(post({ jsonrpc: "2.0", id: 2, method: "ping" }));

    // A gateway instance holds no cross-request state: the deployment contract
    // and activation registry stay authoritative, not this process.
    expect(createExecutor).toHaveBeenCalledTimes(2);
  });

  it("refuses the request when the executor cannot be built", async () => {
    const response = await gateway({
      createExecutor: () => {
        throw new Error("no authorized deployment");
      },
    })(post({ jsonrpc: "2.0", id: 1, method: "ping" }));

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error.code).toBe(-32603);
    // The reason belongs in the gateway's logs, not in the caller's hands.
    expect(JSON.stringify(body)).not.toContain("no authorized deployment");
  });

  // -- protocol framing -----------------------------------------------------

  it("acknowledges a body that asks nothing", async () => {
    const response = await gateway()(
      post({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
    );

    // A notification has no id to answer, so there is nothing to return.
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  it("rejects batches and answers a single message", async () => {
    const handle = gateway();

    const batch = await handle(
      post([
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { jsonrpc: "2.0", id: 2, method: "ping" },
      ]),
    );
    expect(batch.status).toBe(400);

    const single = await handle(post({ jsonrpc: "2.0", id: 1, method: "ping" }));
    expect(await single.json()).toMatchObject({ jsonrpc: "2.0", id: 1 });
  });

  it("rejects a body that is not a JSON-RPC message", async () => {
    const handle = gateway();

    const notJson = await handle(
      new Request(ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: "{",
      }),
    );
    expect(notJson.status).toBe(400);
    expect((await notJson.json()).error.code).toBe(-32700);

    const notRpc = await handle(post({ hello: "world" }));
    expect(notRpc.status).toBe(400);
    expect((await notRpc.json()).error.code).toBe(-32600);

    expect((await handle(post([]))).status).toBe(400);
  });

  it("requires a JSON body and an acceptable response type", async () => {
    const handle = gateway();

    const wrongType = await handle(
      post(
        { jsonrpc: "2.0", id: 1, method: "ping" },
        {
          headers: { "Content-Type": "text/plain" },
        },
      ),
    );
    expect(wrongType.status).toBe(415);

    const wrongAccept = await handle(
      post(
        { jsonrpc: "2.0", id: 1, method: "ping" },
        {
          headers: { Accept: "text/html" },
        },
      ),
    );
    expect(wrongAccept.status).toBe(406);
  });

  it("announces the methods it answers", async () => {
    const options = await gateway()(new Request(ENDPOINT, { method: "OPTIONS" }));
    expect(options.status).toBe(204);
    expect(options.headers.get("Allow")).toContain("POST");

    // No server-initiated stream is offered, so GET has nothing to open.
    const get = await gateway()(new Request(ENDPOINT, { method: "GET" }));
    expect(get.status).toBe(405);
    expect(get.headers.get("Allow")).toContain("POST");
  });

  // -- disconnect and cancellation ------------------------------------------

  it("aborts the in-flight tool call when the client disconnects", async () => {
    const controller = new AbortController();
    let observed: AbortSignal | undefined;
    let hasStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      hasStarted = resolve;
    });

    const executor: MCPToolExecutor = {
      ...createFixtureToolExecutor(),
      callTool: async (_name, _args, signal) => {
        observed = signal;
        hasStarted();
        // Never settles on its own: only the disconnect can end this request.
        await new Promise(() => {});
        throw new Error("unreachable");
      },
    };

    const response = gateway({ createExecutor: () => executor })(
      post(
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_datasets" } },
        {
          signal: controller.signal,
        },
      ),
    );

    await started;
    expect(observed?.aborted).toBe(false);
    controller.abort();

    // The handler returns rather than parking forever, and the work it was
    // doing stops instead of running on against ClickHouse unwatched.
    expect((await response).status).toBe(499);
    expect(observed?.aborted).toBe(true);
  });

  it("refuses a request whose caller has already gone", async () => {
    const controller = new AbortController();
    controller.abort();
    const callTool = vi.fn();

    const response = await gateway({
      createExecutor: () => ({ ...createFixtureToolExecutor(), callTool }),
    })(
      post(
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_datasets" } },
        {
          signal: controller.signal,
        },
      ),
    );

    expect(response.status).toBe(499);
    expect(callTool).not.toHaveBeenCalled();
  });
});
