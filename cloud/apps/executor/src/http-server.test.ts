import { afterEach, describe, expect, it, vi } from "vitest";
import { request as httpRequest, type Server } from "node:http";
import { createExecutorHttpServer } from "./http-server";

const servers: Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
});

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test address.");
  return address.port;
}

function request(port: number, method = "GET"): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: "127.0.0.1", port, path: "/", method }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf8"),
        }),
      );
    });
    request.on("error", reject);
    request.end();
  });
}

describe("executor HTTP adapter", () => {
  it("turns an unexpected handler rejection into a safe response", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const executor = createExecutorHttpServer({
      handle: async () => {
        throw new Error("database password must not escape");
      },
    });
    const port = await listen(executor.server);
    expect(await request(port)).toEqual({
      status: 500,
      body: '{"error":"Internal server error."}',
    });
    expect(executor.activeRequests.size).toBe(0);
    // One JSON line a metric filter can read, without the error's message.
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0]).toHaveLength(1);
    expect(JSON.parse(String(logged.mock.calls[0]?.[0]))).toEqual({
      level: "error",
      message: "Executor HTTP request failed.",
      event: "executor_http_request_failed",
      name: "Error",
    });
    expect(String(logged.mock.calls[0]?.[0])).not.toContain("password");
  });

  it("supervises request-construction failures and releases their controller", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const handle = vi.fn(async () => new Response(null, { status: 204 }));
    const executor = createExecutorHttpServer({ handle });
    const port = await listen(executor.server);
    expect(await request(port, "TRACE")).toEqual({
      status: 500,
      body: '{"error":"Internal server error."}',
    });
    expect(handle).not.toHaveBeenCalled();
    expect(executor.activeRequests.size).toBe(0);
  });

  it("returns an upstream reset as a server error while the client is connected", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const executor = createExecutorHttpServer({
      handle: async () => {
        throw Object.assign(new Error("upstream reset"), { code: "ECONNRESET" });
      },
    });
    const port = await listen(executor.server);
    expect(await request(port)).toEqual({
      status: 500,
      body: '{"error":"Internal server error."}',
    });
    expect(executor.activeRequests.size).toBe(0);
  });

  it("absorbs a reset client, aborts its work, and keeps serving", async () => {
    let calls = 0;
    let started!: () => void;
    let aborted!: () => void;
    const didStart = new Promise<void>((resolve) => {
      started = resolve;
    });
    const didAbort = new Promise<void>((resolve) => {
      aborted = resolve;
    });
    const executor = createExecutorHttpServer({
      handle: async (request) => {
        calls += 1;
        if (calls > 1) return new Response(null, { status: 204 });
        started();
        await new Promise<void>((resolve) =>
          request.signal.addEventListener("abort", () => {
            aborted();
            resolve();
          }),
        );
        throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
      },
    });
    const port = await listen(executor.server);
    const disconnected = httpRequest({ host: "127.0.0.1", port, path: "/", method: "GET" });
    disconnected.on("error", () => {});
    disconnected.end();
    await didStart;
    disconnected.destroy();
    await didAbort;
    await vi.waitFor(() => expect(executor.activeRequests.size).toBe(0));
    expect(await request(port)).toEqual({ status: 204, body: "" });
  });
});
