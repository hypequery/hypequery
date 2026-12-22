import { describe, expect, it, vi } from "vitest";
import { createFixtureToolExecutor } from "./fixture-executor";
import { handleMcpGatewayRequest } from "./gateway";
import { MCP_MAX_REQUEST_BYTES, MCP_MAX_RESPONSE_BYTES } from "../mcp-catalog/request-budget";

const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
function request(body: unknown = ping, headers: Record<string, string> = {}) {
  return new Request("https://cloud.example/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}
const fixture = { createExecutor: createFixtureToolExecutor };

describe("MCP gateway boundaries", () => {
  // A wildcard is refused here rather than deeper: the SDK transport applies
  // the same rule, so this only decides which 406 the caller sees.
  it.each([
    "text/event-stream",
    "application/json",
    "*/*",
    "",
    "application/json;q=0, text/event-stream",
  ])("rejects incompatible Accept %s before setup", async (accept) => {
    const createExecutor = vi.fn(createFixtureToolExecutor);
    expect(
      (await handleMcpGatewayRequest(request(ping, { accept }), { createExecutor })).status,
    ).toBe(406);
    expect(createExecutor).not.toHaveBeenCalled();
  });

  it("rejects unsupported protocol versions before setup", async () => {
    const createExecutor = vi.fn(createFixtureToolExecutor);
    expect(
      (
        await handleMcpGatewayRequest(request(ping, { "mcp-protocol-version": "1900-01-01" }), {
          createExecutor,
        })
      ).status,
    ).toBe(400);
    expect(createExecutor).not.toHaveBeenCalled();
    expect(
      (
        await handleMcpGatewayRequest(
          request(ping, { "mcp-protocol-version": "2025-11-25" }),
          fixture,
        )
      ).status,
    ).toBe(200);
  });

  it("rejects oversized bodies without a Content-Length before setup", async () => {
    const createExecutor = vi.fn(createFixtureToolExecutor);
    const response = await handleMcpGatewayRequest(
      request({ ...ping, params: { value: "x".repeat(MCP_MAX_REQUEST_BYTES) } }),
      { createExecutor },
    );
    expect(response.status).toBe(413);
    expect(createExecutor).not.toHaveBeenCalled();
  });

  it("bounds the complete serialized response", async () => {
    const response = await handleMcpGatewayRequest(
      request({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "query_dataset" } }),
      {
        createExecutor: () => ({
          ...createFixtureToolExecutor(),
          callTool: async () => ({
            content: [{ type: "text", text: "x".repeat(MCP_MAX_RESPONSE_BYTES) }],
          }),
        }),
      },
    );
    expect(response.status).toBe(502);
    expect((await response.text()).length).toBeLessThan(1000);
  });

  it("acknowledges a cancellation it cannot deliver, and builds nothing for it", async () => {
    const createExecutor = vi.fn(createFixtureToolExecutor);
    const response = await handleMcpGatewayRequest(
      request({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 77 } }),
      { createExecutor },
    );
    // There is no other request in this process to stop, but a notification
    // carries no id, so refusing it would answer nothing and would make a
    // client's ordinary cancellation look like a protocol failure.
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
    expect(createExecutor).not.toHaveBeenCalled();
  });

  it("expires a stalled request body and cancels its reader", async () => {
    const cancel = vi.fn();
    const createExecutor = vi.fn(createFixtureToolExecutor);
    const slow = new Request("https://cloud.example/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: new ReadableStream({ cancel }),
      duplex: "half",
    } as RequestInit);
    expect((await handleMcpGatewayRequest(slow, { createExecutor, timeoutMs: 10 })).status).toBe(
      504,
    );
    expect(cancel).toHaveBeenCalled();
    expect(createExecutor).not.toHaveBeenCalled();
  });

  it("expires executor setup and does not use a late factory result", async () => {
    let finish!: (value: ReturnType<typeof createFixtureToolExecutor>) => void;
    let signal: AbortSignal | undefined;
    const callTool = vi.fn();
    const response = await handleMcpGatewayRequest(request(), {
      timeoutMs: 10,
      createExecutor: (context) => {
        signal = context.signal;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    });
    expect(response.status).toBe(504);
    expect(signal?.aborted).toBe(true);
    finish({ ...createFixtureToolExecutor(), callTool });
    await Promise.resolve();
    expect(callTool).not.toHaveBeenCalled();
  });

  it("expires execution and aborts the tool handler", async () => {
    let signal: AbortSignal | undefined;
    const response = await handleMcpGatewayRequest(
      request({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "query_dataset" } }),
      {
        timeoutMs: 10,
        createExecutor: () => ({
          ...createFixtureToolExecutor(),
          callTool: async (_name, _args, value) => {
            signal = value;
            await new Promise<void>((resolve) =>
              value!.addEventListener("abort", () => resolve(), { once: true }),
            );
            return { content: [] };
          },
        }),
      },
    );
    expect(response.status).toBe(504);
    expect(signal?.aborted).toBe(true);
  });
});
