import type { CloudSemanticExecutionResponse } from "@hypequery-app/execution-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionQueryRefusal } from "./connection-queries.js";
import { createExecutorService, type ExecutorService } from "./service.js";

const TOKEN = "executor-token-that-is-long-enough-to-pass";
const REQUEST_ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
const REVISION = "a".repeat(64);

function invocation(overrides: Record<string, unknown> = {}) {
  return {
    kind: "hypequery-cloud-semantic-execution",
    version: 2,
    requestId: REQUEST_ID,
    target: { projectId: "project-1" },
    activationRevision: REVISION,
    principal: { subject: "credential-id", roles: ["analyst"], scopes: ["orders:read"] },
    operation: { kind: "dataset", dataset: "orders", measures: ["revenue"] },
    ...overrides,
  };
}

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

function post(body: unknown, init: RequestInit = {}) {
  return new Request("http://executor.internal/v1/semantic-invocations", {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...init,
  });
}

function get(path: string, authenticated = true) {
  return new Request(`http://executor.internal${path}`, {
    headers: authenticated ? { authorization: `Bearer ${TOKEN}` } : {},
  });
}

describe("executor service", () => {
  let handle: ReturnType<typeof vi.fn>;
  let operationalLogger: ReturnType<typeof vi.fn>;
  let service: ExecutorService;

  beforeEach(() => {
    handle = vi.fn(async () => ok);
    operationalLogger = vi.fn();
    service = createExecutorService({ token: TOKEN, handle, operationalLogger });
  });

  it("answers a valid invocation through the injected handler", async () => {
    const response = await service.handle(
      post(invocation(), {
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
          traceparent: `00-${"b".repeat(32)}-${"c".repeat(16)}-01`,
        },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true });
    expect(handle).toHaveBeenCalledTimes(1);
    expect(handle.mock.calls[0]![0]).toMatchObject({
      requestId: REQUEST_ID,
      target: { projectId: "project-1" },
    });
    expect(operationalLogger).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "executor_invocation_completed",
        requestId: REQUEST_ID,
        traceId: "b".repeat(32),
        dataset: "orders",
        outcomeCategory: "success",
      }),
    );
    expect(JSON.stringify(operationalLogger.mock.calls)).not.toContain("credential-id");
    expect(JSON.stringify(operationalLogger.mock.calls)).not.toContain("revenue");
  });

  it("refuses a missing, malformed, or wrong bearer token", async () => {
    for (const headers of [
      {},
      { authorization: "Bearer wrong-token-wrong-token-wrong-tok" },
      { authorization: TOKEN },
    ]) {
      const response = await service.handle(
        new Request("http://executor.internal/v1/semantic-invocations", {
          method: "POST",
          headers: headers as HeadersInit,
          body: JSON.stringify(invocation()),
        }),
      );

      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        failure: { category: "unauthenticated", code: "HQ_EXEC_UNAUTHORIZED" },
      });
    }
    expect(handle).not.toHaveBeenCalled();
  });

  it("refuses a malformed envelope without reaching the handler", async () => {
    const response = await service.handle(post(invocation({ activationRevision: "nope" })));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      failure: { category: "input-invalid", code: "HQ_EXEC_ACTIVATION_INVALID" },
    });
    expect(handle).not.toHaveBeenCalled();
  });

  // A rolling deploy: a gateway still sending version-1 envelopes.
  it("answers an envelope of another version as retryable unavailability", async () => {
    const response = await service.handle(
      post(
        invocation({
          version: 1,
          target: { project: "acme:analytics", environment: "production" },
        }),
      ),
    );

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).not.toBeNull();
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      failure: {
        category: "executor-unavailable",
        code: "HQ_EXEC_ENVELOPE_INVALID",
        path: "version",
        retryable: true,
      },
    });
    expect(handle).not.toHaveBeenCalled();
  });

  it("refuses a body that is not JSON", async () => {
    const response = await service.handle(post("{"));

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      failure: { code: "HQ_EXEC_BODY_INVALID" },
    });
  });

  // 501 rather than 404: the deployment really does declare the target, and
  // the app has chosen not to host it. A caller needs to tell those apart.
  it("refuses a standalone metric as an unsupported capability", async () => {
    const response = await service.handle(
      post(
        invocation({ operation: { kind: "metric", dataset: "orders", metric: "totalRevenue" } }),
      ),
    );

    expect(response.status).toBe(501);
    await expect(response.json()).resolves.toMatchObject({
      failure: { category: "unsupported-capability", code: "HQ_EXEC_OPERATION_NOT_HOSTED" },
    });
    expect(handle).not.toHaveBeenCalled();
  });

  it("refuses an oversized body on its declared length", async () => {
    const response = await service.handle(
      new Request("http://executor.internal/v1/semantic-invocations", {
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json",
          "content-length": "999999999",
        },
        body: JSON.stringify(invocation()),
      }),
    );

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({
      failure: { category: "budget-exceeded", code: "HQ_EXEC_BODY_TOO_LARGE" },
    });
    expect(handle).not.toHaveBeenCalled();
  });

  // Content-Length is a claim, not a fact: a chunked body has none and a lying
  // one is trivial to send. So the stream itself is counted as it arrives, and
  // a body that never declares a length is still cut off at the ceiling.
  it("refuses an oversized streamed body that declares no length", async () => {
    const small = createExecutorService({ token: TOKEN, handle, maxBodyBytes: 1_024 });
    let enqueued = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        // 16 chunks of 256 bytes: the ceiling is passed a quarter of the way
        // in, so a service that only checked at the end would still pass the
        // status assertion but would have buffered four times the limit.
        if (enqueued >= 16) return controller.close();
        enqueued += 1;
        controller.enqueue(new TextEncoder().encode("x".repeat(256)));
      },
    });

    const request = new Request("http://executor.internal/v1/semantic-invocations", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect(request.headers.get("content-length")).toBeNull();

    const response = await small.handle(request);

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({
      failure: { category: "budget-exceeded", code: "HQ_EXEC_BODY_TOO_LARGE" },
    });
    expect(handle).not.toHaveBeenCalled();
    // Stopped reading rather than draining the whole stream first.
    expect(enqueued).toBeLessThan(16);
  });

  it("counts a well-formed body against a lowered ceiling", async () => {
    const small = createExecutorService({ token: TOKEN, handle, maxBodyBytes: 64 });
    const response = await small.handle(post(invocation()));

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({
      failure: { code: "HQ_EXEC_BODY_TOO_LARGE" },
    });
  });

  it("reports a cancelled request rather than a failure", async () => {
    const controller = new AbortController();
    handle.mockImplementation(async () => {
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    });

    const response = await service.handle(post(invocation(), { signal: controller.signal }));

    expect(response.status).toBe(499);
    await expect(response.json()).resolves.toMatchObject({
      failure: { category: "cancelled", code: "HQ_EXEC_CLIENT_DISCONNECTED" },
    });
  });

  it("returns a retryable failure when the handler throws, and logs no arguments", async () => {
    handle.mockRejectedValue(new Error("ClickHouse said password=hunter2"));

    const response = await service.handle(post(invocation({ tenantId: "customer-42" })));

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toMatchObject({
      failure: { category: "executor-failed", retryable: true },
    });
    const logged = JSON.stringify(operationalLogger.mock.calls);
    expect(logged).not.toContain("hunter2");
    expect(logged).not.toContain("customer-42");
    expect(logged).toContain(REQUEST_ID);
  });

  describe("draining", () => {
    it("refuses new invocations once draining, retryably", async () => {
      service.drain();

      const response = await service.handle(post(invocation()));

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        failure: { category: "executor-unavailable", code: "HQ_EXEC_DRAINING", retryable: true },
      });
      expect(handle).not.toHaveBeenCalled();
    });

    it("counts an accepted invocation while its body is still streaming", async () => {
      const encoded = new TextEncoder().encode(JSON.stringify(invocation()));
      let finishBody: () => void = () => undefined;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoded.slice(0, 1));
          finishBody = () => {
            controller.enqueue(encoded.slice(1));
            controller.close();
          };
        },
      });
      const request = new Request("http://executor.internal/v1/semantic-invocations", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body,
        duplex: "half",
      } as RequestInit);

      const pending = service.handle(request);
      await vi.waitFor(() => expect(service.inFlight).toBe(1));
      service.drain();
      expect(service.inFlight).toBe(1);

      finishBody();
      await expect(pending).resolves.toMatchObject({ status: 200 });
      expect(handle).toHaveBeenCalledTimes(1);
      expect(service.inFlight).toBe(0);
    });

    it("keeps reporting in-flight work so shutdown can wait for it", async () => {
      let release: () => void = () => undefined;
      let markStarted: () => void = () => undefined;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      handle.mockImplementation(() => {
        markStarted();
        return new Promise<CloudSemanticExecutionResponse>((resolve) => {
          release = () => resolve(ok);
        });
      });

      const pending = service.handle(post(invocation()));
      await started;
      expect(service.inFlight).toBe(1);
      service.drain();
      expect(service.inFlight).toBe(1);

      release();
      await pending;
      expect(service.inFlight).toBe(0);
    });
  });

  // Past the instance ceiling the worker refuses without reading the
  // body, closed and retryable, with a hint the gateway forwards.
  describe("admission", () => {
    it("refuses past the in-flight ceiling before reading the body", async () => {
      let release: () => void = () => undefined;
      handle.mockImplementation(
        () =>
          new Promise<CloudSemanticExecutionResponse>((resolve) => {
            release = () => resolve(ok);
          }),
      );
      service = createExecutorService({ token: TOKEN, handle, operationalLogger, maxInFlight: 1 });
      const holding = service.handle(post(invocation()));
      await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(1));

      const body = new ReadableStream<Uint8Array>({
        pull() {
          throw new Error("the refused request's body must not be read");
        },
      });
      const response = await service.handle(post(body as never, { duplex: "half" } as RequestInit));

      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        failure: { category: "executor-unavailable", code: "HQ_EXEC_SATURATED", retryable: true },
      });
      expect(handle).toHaveBeenCalledTimes(1);

      release();
      await holding;
      handle.mockResolvedValue(ok);
      expect((await service.handle(post(invocation()))).status).toBe(200);
    });

    it("answers the handler's capacity refusal as a retryable 503", async () => {
      handle.mockResolvedValue({
        ok: false,
        failure: {
          kind: "hypequery-semantic-invocation-failure",
          version: 1,
          category: "executor-unavailable",
          code: "HQ_EXEC_SATURATED",
          message: "The execution service is temporarily unavailable.",
          retryable: true,
          relist: false,
        },
      });

      const response = await service.handle(post(invocation()));

      expect(response.status).toBe(503);
      expect(response.headers.get("retry-after")).toBe("1");
      await expect(response.json()).resolves.toMatchObject({
        failure: { code: "HQ_EXEC_SATURATED" },
      });
    });

    // The status the gateway answers the same failure with, not a blanket 400.
    it.each([
      ["input-invalid", "HQ_SEMANTIC_INPUT_INVALID", 400],
      ["not-found", "HQ_EXEC_TARGET_NOT_FOUND", 404],
      ["stale-activation", "HQ_EXEC_ACTIVATION_NOT_CALLABLE", 409],
      ["configuration-invalid", "HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED", 500],
      ["executor-failed", "HQ_SEMANTIC_EXECUTION_FAILED", 502],
      ["cancelled", "HQ_SEMANTIC_CANCELLED", 504],
      ["cancelled", "HQ_EXEC_CLIENT_DISCONNECTED", 499],
    ] as const)(
      "answers a handler's %s failure (%s) with HTTP %i",
      async (category, code, status) => {
        handle.mockResolvedValue({
          ok: false,
          failure: {
            kind: "hypequery-semantic-invocation-failure",
            version: 1,
            category,
            code,
            message: "failed",
            retryable: false,
            relist: false,
          },
        });

        const response = await service.handle(post(invocation()));

        expect(response.status).toBe(status);
        expect(response.headers.get("retry-after")).toBeNull();
        await expect(response.json()).resolves.toMatchObject({ ok: false, failure: { code } });
      },
    );
  });

  describe("lifecycle", () => {
    it("never counts a health or readiness probe as in-flight work", async () => {
      let release!: () => void;
      const ready = vi.fn(() => new Promise<boolean>((resolve) => (release = () => resolve(true))));
      const probed = createExecutorService({ token: TOKEN, handle, operationalLogger, ready });

      const readiness = probed.handle(get("/readyz", false));
      await vi.waitFor(() => expect(ready).toHaveBeenCalled());
      expect(probed.inFlight).toBe(0);
      release();
      expect((await readiness).status).toBe(200);
    });

    it("moves serving, draining, closed, and never back", async () => {
      expect(service.lifecycle.phase).toBe("serving");
      service.drain();
      expect(service.lifecycle.phase).toBe("draining");
      await service.close();
      expect(service.lifecycle.phase).toBe("closed");
      service.drain();
      expect(service.lifecycle.phase).toBe("closed");
      expect((await service.handle(post(invocation()))).status).toBe(503);
    });
  });

  describe("health", () => {
    // Liveness answers without a credential: a platform health checker holds
    // none, and a process that cannot say "I am running" cannot be restarted
    // automatically when it wedges.
    it("answers liveness unauthenticated", async () => {
      const response = await service.handle(get("/healthz", false));

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ status: "ok" });
    });

    it("reports unavailable when an authoritative store cannot be reached", async () => {
      const unhealthy = createExecutorService({
        token: TOKEN,
        handle,
        ready: async () => false,
      });

      const response = await unhealthy.handle(get("/readyz", false));

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({ status: "unavailable" });
    });

    it("treats a throwing readiness probe as unavailable rather than crashing", async () => {
      const unhealthy = createExecutorService({
        token: TOKEN,
        handle,
        ready: async () => {
          throw new Error("postgres unreachable");
        },
      });

      const response = await unhealthy.handle(get("/readyz", false));

      expect(response.status).toBe(503);
    });

    it("reports draining before it reports ready", async () => {
      service.drain();

      const response = await service.handle(get("/readyz", false));

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toEqual({ status: "draining" });
    });
  });

  it("refuses an unknown path and a wrong method", async () => {
    const unknown = await service.handle(get("/v1/anything"));
    expect(unknown.status).toBe(404);

    const wrongMethod = await service.handle(
      new Request("http://executor.internal/v1/semantic-invocations", {
        method: "GET",
        headers: { authorization: `Bearer ${TOKEN}` },
      }),
    );
    expect(wrongMethod.status).toBe(405);
  });

  describe("capabilities", () => {
    it("lists this build's features to an authenticated caller", async () => {
      const response = await service.handle(get("/v1/capabilities"));
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        kind: "hypequery-cloud-executor-capabilities",
        version: 1,
        features: ["relationship-measures"],
      });
      expect(handle).not.toHaveBeenCalled();
    });

    it("refuses a caller without the service token", async () => {
      const response = await service.handle(get("/v1/capabilities", false));
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({
        ok: false,
        failure: { category: "unauthenticated", code: "HQ_EXEC_UNAUTHORIZED" },
      });
    });

    it("refuses a method other than GET", async () => {
      const response = await service.handle(
        new Request("http://executor.internal/v1/capabilities", {
          method: "POST",
          headers: { authorization: `Bearer ${TOKEN}` },
        }),
      );
      expect(response.status).toBe(405);
    });
  });

  it("refuses a token that is too short to be real", () => {
    expect(() => createExecutorService({ token: "short", handle })).toThrow(
      "Executor service token is invalid.",
    );
  });
});

describe("stored connection queries (decision 0021)", () => {
  const query = {
    requestId: "req-1",
    target: { projectId: "proj-1" },
    sql: "SELECT 1",
    settings: {},
    params: {},
    maxBytes: 1_024,
    timeoutMs: 1_000,
  };
  const send = (path: string, body: unknown, token = TOKEN) =>
    new Request(`http://executor${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  function withConnections(overrides: Partial<{ query: unknown }> = {}) {
    const connectionQueries = {
      query: vi.fn(async () => ({
        ok: true as const,
        outcome: "answered" as const,
        status: 200,
        exceptionCode: null,
        body: "1\n",
      })),
      ...overrides,
    };
    const service = createExecutorService({
      token: TOKEN,
      handle: vi.fn(),
      connectionQueries: connectionQueries as never,
    });
    return { service, connectionQueries };
  }

  it("requires the service token before reading the body", async () => {
    const { service, connectionQueries } = withConnections();
    const response = await service.handle(send("/v1/connection-queries", query, "x".repeat(40)));
    expect(response.status).toBe(401);
    expect(connectionQueries.query).not.toHaveBeenCalled();
  });

  it("forwards a valid query and returns the raw answer", async () => {
    const { service } = withConnections();
    const response = await service.handle(send("/v1/connection-queries", query));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, outcome: "answered", body: "1\n" });
  });

  it("refuses a body that names a credential", async () => {
    const { service, connectionQueries } = withConnections();
    const response = await service.handle(
      send("/v1/connection-queries", { ...query, password: "x" }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ ok: false, code: "HQ_EXEC_BODY_INVALID" });
    expect(connectionQueries.query).not.toHaveBeenCalled();
  });

  it("maps a refusal to its status and code, and hides any other error", async () => {
    const refused = await withConnections({
      query: vi.fn(async () => {
        throw new ConnectionQueryRefusal("HQ_EXEC_TARGET_NOT_FOUND");
      }),
    }).service.handle(send("/v1/connection-queries", query));
    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual({ ok: false, code: "HQ_EXEC_TARGET_NOT_FOUND" });

    const { service } = withConnections({
      query: vi.fn(async () => {
        throw new Error("connect ECONNREFUSED internal-host:5432");
      }),
    });
    const failed = await service.handle(send("/v1/connection-queries", query));
    expect(failed.status).toBe(502);
    expect(await failed.text()).not.toContain("internal-host");
  });

  it("is refused while draining", async () => {
    const { service } = withConnections();
    service.drain();
    const response = await service.handle(send("/v1/connection-queries", query));
    expect(response.status).toBe(503);
  });

  it("has no route that copies or returns a credential", async () => {
    const { service, connectionQueries } = withConnections();
    const response = await service.handle(send("/v1/connection-copies", query));
    expect(response.status).toBe(404);
    expect(connectionQueries.query).not.toHaveBeenCalled();
  });

  it("does not exist when the executor has no connection handler", async () => {
    const service = createExecutorService({ token: TOKEN, handle: vi.fn() });
    const response = await service.handle(send("/v1/connection-queries", query));
    expect(response.status).toBe(404);
  });
});

describe("executor compile route", () => {
  const compiled = {
    ok: true as const,
    compilation: {
      sql: "SELECT sum(amount) AS revenue FROM analytics.orders",
      parameters: [],
      activationRevision: REVISION,
      preflight: [],
    },
  };
  const compilePost = (body: unknown) =>
    new Request("http://executor.internal/v1/semantic-compilations", {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("answers through the compile handler, never the invocation one", async () => {
    const handle = vi.fn(async () => ok);
    const compile = vi.fn(async () => compiled);
    const operationalLogger = vi.fn();
    const service = createExecutorService({ token: TOKEN, handle, compile, operationalLogger });
    const response = await service.handle(compilePost(invocation()));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(compiled);
    expect(compile).toHaveBeenCalledTimes(1);
    expect(handle).not.toHaveBeenCalled();
    expect(operationalLogger).toHaveBeenCalledWith(
      expect.objectContaining({ operation: "compile", outcomeCategory: "success" }),
    );
    // The SQL is the caller's answer, never an operational log line.
    expect(JSON.stringify(operationalLogger.mock.calls)).not.toContain("analytics.orders");
  });

  it("refuses a funnel as unsupported, and is not found without a handler", async () => {
    const compile = vi.fn(async () => compiled);
    const service = createExecutorService({ token: TOKEN, handle: vi.fn(), compile });
    const eq = (name: string, value: string, operator = "eq") => ({
      kind: "comparison",
      operator,
      left: { kind: "reference", name },
      right: { kind: "literal", value },
    });
    const funnel = await service.handle(
      compilePost(
        invocation({
          operation: {
            kind: "funnel",
            dataset: "activity",
            steps: [
              { name: "a", where: [eq("eventName", "signup")] },
              { name: "b", where: [eq("eventName", "query_run")] },
            ],
            window: "7 day",
            filters: [eq("occurredAt", "2026-10-01", "gte"), eq("occurredAt", "2026-11-01", "lt")],
          },
        }),
      ),
    );
    await expect(funnel.json()).resolves.toMatchObject({
      ok: false,
      failure: { category: "unsupported-capability", code: "HQ_EXEC_OPERATION_NOT_HOSTED" },
    });
    expect(compile).not.toHaveBeenCalled();

    const without = createExecutorService({ token: TOKEN, handle: vi.fn() });
    expect((await without.handle(compilePost(invocation()))).status).toBe(404);
  });
});
