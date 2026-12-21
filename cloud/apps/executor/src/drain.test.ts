import type { AddressInfo } from "node:net";
import type { CloudSemanticExecutionResponse } from "@hypequery-app/execution-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createExecutorHttpServer } from "./http-server.js";
import { createExecutorService } from "./service.js";
import { shutdownExecutor } from "./shutdown.js";

/**
 * Drain verification: a real listener under concurrent load is given a
 * SIGTERM-equivalent shutdown. Work that fits the grace period finishes,
 * new work and readiness are refused while draining, work past the deadline
 * is aborted, and the whole shutdown is bounded by the grace period.
 */

const TOKEN = "executor-token-that-is-long-enough-to-pass";
const REVISION = "a".repeat(64);
const FAST = 20;
const SLOW = 2;
const GRACE_MS = 600;

const ok: CloudSemanticExecutionResponse = {
  ok: true,
  result: {
    kind: "hypequery-semantic-invocation-result",
    version: 1,
    activationRevision: REVISION,
    data: [{ revenue: 100 }],
    meta: { rowCount: 1 },
  },
};

function invocation(index: number, dataset: string) {
  return {
    kind: "hypequery-cloud-semantic-execution",
    version: 2,
    requestId: `3f1d9c2e-5b4a-4c8d-9e7f-${String(index).padStart(12, "0")}`,
    target: { projectId: "project-1" },
    activationRevision: REVISION,
    principal: { subject: "credential-id", roles: ["analyst"], scopes: ["orders:read"] },
    operation: { kind: "dataset", dataset, measures: ["revenue"] },
  };
}

function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

describe("executor drain under load", () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  it("finishes in-grace work, refuses new work, aborts the rest, and stops in bounded time", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    cleanups.push(() => vi.restoreAllMocks());

    let started = 0;
    let allStarted!: () => void;
    const everyoneRunning = new Promise<void>((resolve) => (allStarted = resolve));
    const aborted: string[] = [];

    const service = createExecutorService({
      token: TOKEN,
      maxInFlight: FAST + SLOW + 8,
      operationalLogger: () => undefined,
      handle: async (request, signal) => {
        started += 1;
        if (started === FAST + SLOW) allStarted();
        try {
          // Fast work finishes inside the grace period; slow work cannot.
          await wait(request.operation.dataset === "slow" ? 30_000 : 250, signal);
        } catch (error) {
          aborted.push(request.operation.dataset);
          throw error;
        }
        return ok;
      },
    });
    const { server, activeRequests } = createExecutorHttpServer(service);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => server.closeAllConnections());
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const call = (index: number, dataset: string) =>
      fetch(`${origin}/v1/semantic-invocations`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify(invocation(index, dataset)),
      }).then(
        (response) => response.status,
        () => "transport-closed" as const,
      );

    const fast = Array.from({ length: FAST }, (_, index) => call(index, "orders"));
    const slow = Array.from({ length: SLOW }, (_, index) => call(FAST + index, "slow"));
    await everyoneRunning;

    const shutdownStarted = performance.now();
    const shutdown = shutdownExecutor({ service, server, activeRequests, graceMs: GRACE_MS });

    // While draining, the listener still answers, but refuses new work.
    const readiness = await fetch(`${origin}/readyz`);
    expect(readiness.status).toBe(503);
    await expect(readiness.json()).resolves.toEqual({ status: "draining" });
    expect(await call(99, "orders")).toBe(503);

    const report = await shutdown;
    const shutdownMs = performance.now() - shutdownStarted;

    expect(await Promise.all(fast)).toEqual(Array(FAST).fill(200));
    for (const status of await Promise.all(slow)) {
      expect([499, "transport-closed"]).toContain(status);
    }
    expect(aborted).toEqual(["slow", "slow"]);
    expect(service.inFlight).toBe(0);
    expect(report).toMatchObject({
      event: "executor_shutdown_completed",
      inFlightAtDrain: FAST + SLOW,
      graceMs: GRACE_MS,
      forced: true,
      abortedRequests: SLOW,
    });
    expect(report.drainMs).toBeGreaterThanOrEqual(GRACE_MS - 50);
    // Bounded: the grace period plus the time to unwind aborted work.
    expect(shutdownMs).toBeLessThan(GRACE_MS + 1_500);

    // The draining refusal is one JSON line the stack's metric filter can read.
    const refusal = warn.mock.calls
      .map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
      .find((line) => line.event === "executor_capacity_refused");
    expect(refusal).toMatchObject({ level: "warn", reason: "draining" });
  });

  it("is not forced when every accepted request finishes inside the grace period", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    cleanups.push(() => vi.restoreAllMocks());
    let release!: () => void;
    const running = new Promise<void>((resolve) => (release = resolve));
    const service = createExecutorService({
      token: TOKEN,
      operationalLogger: () => undefined,
      handle: async (_request, signal) => {
        release();
        await wait(100, signal);
        return ok;
      },
    });
    const { server, activeRequests } = createExecutorHttpServer(service);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => server.closeAllConnections());
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const pending = fetch(`${origin}/v1/semantic-invocations`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(invocation(1, "orders")),
    });
    await running;
    const report = await shutdownExecutor({ service, server, activeRequests, graceMs: 5_000 });

    expect((await pending).status).toBe(200);
    expect(report).toMatchObject({ forced: false, abortedRequests: 0, inFlightAtDrain: 1 });
    expect(report.drainMs).toBeLessThan(5_000);
  });
});
