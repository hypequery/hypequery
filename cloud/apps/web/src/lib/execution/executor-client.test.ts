import { validateCloudSemanticExecutionRequest } from "@hypequery-app/execution-contract";
import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from "@hypequery/protocol";
import { describe, expect, it, vi } from "vitest";
import {
  compileWithExecutionService,
  EXECUTOR_REQUEST_TIMEOUT_MS,
  executorRequestTimeoutMs,
  invokeExecutionService,
} from "./executor-client";
import type { ExecutionPool } from "./executor-destination";

const REVISION = "a".repeat(64);
const REQUEST_ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";

const pool: ExecutionPool = Object.freeze({
  name: "default",
  url: new URL("https://executor.internal"),
  token: "executor-token-that-is-long-enough-to-pass",
});

// Built through the real validator rather than cast: the protocol brands its
// identifier types, so a hand-written literal needs an `as` that would also
// hide a fixture drifting out of shape.
const request = validateCloudSemanticExecutionRequest({
  kind: "hypequery-cloud-semantic-execution",
  version: 2,
  requestId: REQUEST_ID,
  target: { projectId: "project-id" },
  activationRevision: REVISION,
  principal: { subject: "credential-id", roles: ["analyst"], scopes: ["orders:read"] },
  operation: { kind: "dataset", dataset: "orders", measures: ["revenue"] },
});

const successBody = {
  ok: true,
  result: {
    kind: "hypequery-semantic-invocation-result",
    version: 1,
    activationRevision: REVISION,
    data: [{ revenue: 100 }],
    meta: { rowCount: 1 },
  },
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("execution service client", () => {
  it("posts the invocation to the pool with its bearer token", async () => {
    const doFetch = vi.fn(async () => jsonResponse(successBody));

    const traceparent = `00-${"b".repeat(32)}-${"c".repeat(16)}-01`;
    const result = await invokeExecutionService(
      { request, traceparent },
      { pool, fetch: doFetch as never },
    );

    expect(result.ok).toBe(true);
    const [url, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    expect(url.href).toBe("https://executor.internal/v1/semantic-invocations");
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${pool.token}`);
    expect(new Headers(init.headers).get("traceparent")).toBe(traceparent);
    expect(JSON.parse(init.body as string)).toMatchObject({ requestId: REQUEST_ID });
  });

  // A 3xx would be an executor telling the gateway where to send a principal
  // and a resolved tenant. That must not be negotiable over the wire.
  it("never follows a redirect", async () => {
    const doFetch = vi.fn(async () => jsonResponse(successBody));

    await invokeExecutionService({ request }, { pool, fetch: doFetch as never });

    const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    expect(init.redirect).toBe("error");
  });

  it("forwards a failure envelope the executor authored", async () => {
    const authored = {
      ok: false,
      failure: {
        kind: "hypequery-semantic-invocation-failure",
        version: 1,
        category: "forbidden",
        code: "HQ_SEMANTIC_FORBIDDEN",
        message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES.forbidden,
        retryable: false,
        relist: false,
      },
    };
    const doFetch = vi.fn(async () => jsonResponse(authored, 403));

    const result = await invokeExecutionService({ request }, { pool, fetch: doFetch as never });

    expect(result).toMatchObject({ ok: false, failure: { code: "HQ_SEMANTIC_FORBIDDEN" } });
  });

  it("reports an unreachable executor as retryable rather than throwing", async () => {
    const doFetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });

    const result = await invokeExecutionService({ request }, { pool, fetch: doFetch as never });

    expect(result).toMatchObject({
      ok: false,
      failure: {
        category: "executor-unavailable",
        code: "HQ_CLOUD_EXECUTOR_UNREACHABLE",
        retryable: true,
      },
    });
  });

  it("reports a timeout as retryable", async () => {
    const doFetch = vi.fn(
      (_url: URL, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );

    const result = await invokeExecutionService(
      { request },
      { pool, fetch: doFetch as never, timeoutMs: 10 },
    );

    expect(result).toMatchObject({
      ok: false,
      failure: {
        category: "executor-unavailable",
        code: "HQ_CLOUD_EXECUTOR_TIMEOUT",
        retryable: true,
      },
    });
  });

  it("classifies a body stream failure as unavailable rather than oversized", async () => {
    const doFetch = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new Error("connection lost after headers"));
            },
          }),
          { status: 200 },
        ),
    );

    const result = await invokeExecutionService({ request }, { pool, fetch: doFetch as never });

    expect(result).toMatchObject({
      failure: { category: "executor-unavailable", code: "HQ_CLOUD_EXECUTOR_UNREACHABLE" },
    });
  });

  it("distinguishes a caller disconnect from a timeout", async () => {
    const controller = new AbortController();
    const doFetch = vi.fn((_url: URL, init: RequestInit) => {
      // Abort after the listener is attached; aborting first would leave the
      // promise hanging, which is a bug in the fake rather than the client.
      const pending = new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
      controller.abort();
      return pending;
    });

    const result = await invokeExecutionService(
      { request, signal: controller.signal },
      { pool, fetch: doFetch as never },
    );

    expect(result).toMatchObject({
      ok: false,
      failure: { category: "cancelled", code: "HQ_CLOUD_EXECUTOR_CANCELLED" },
    });
  });

  // A proxy's HTML error page and a refusal the executor wrote must not be
  // mistaken for one another.
  it("treats an unparseable 5xx as unavailable and an unparseable 200 as invalid output", async () => {
    const gatewayError = vi.fn(async () => new Response("<html>502</html>", { status: 502 }));
    await expect(
      invokeExecutionService({ request }, { pool, fetch: gatewayError as never }),
    ).resolves.toMatchObject({
      failure: { category: "executor-unavailable", retryable: true },
    });

    const nonsense = vi.fn(async () => jsonResponse({ rows: [] }, 200));
    await expect(
      invokeExecutionService({ request }, { pool, fetch: nonsense as never }),
    ).resolves.toMatchObject({
      failure: { category: "output-invalid", code: "HQ_CLOUD_EXECUTOR_RESPONSE_INVALID" },
    });
  });

  it("refuses a response larger than its ceiling without buffering it all", async () => {
    let chunks = 0;
    const doFetch = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              if (chunks >= 8) return controller.close();
              chunks += 1;
              controller.enqueue(new TextEncoder().encode("x".repeat(1_024)));
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );

    const result = await invokeExecutionService(
      { request },
      // 8 chunks of 1 KiB against a 2 KiB ceiling: passed a quarter of the way
      // in, so a client that only checked at the end would still pass the
      // assertion while having buffered four times the limit.
      { pool, fetch: doFetch as never, timeoutMs: 5_000, maxResponseBytes: 2_048 },
    );

    expect(chunks).toBeLessThan(8);
    expect(result).toMatchObject({
      failure: { category: "output-invalid", code: "HQ_CLOUD_EXECUTOR_RESPONSE_TOO_LARGE" },
    });
  });

  // Decision 0008: a lost response is not evidence the query did not run.
  it("does not retry after the executor has been reached", async () => {
    const doFetch = vi.fn(async () => jsonResponse({ ok: false }, 500));

    await invokeExecutionService({ request }, { pool, fetch: doFetch as never });

    expect(doFetch).toHaveBeenCalledTimes(1);
  });

  it("sends no ClickHouse credential or connection detail", async () => {
    const doFetch = vi.fn(async () => jsonResponse(successBody));

    await invokeExecutionService({ request }, { pool, fetch: doFetch as never });

    const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    const sent = JSON.stringify({ body: init.body, headers: init.headers }).toLowerCase();
    for (const forbidden of ["password", "clickhouse", "secret", "connectionstring", "host"]) {
      expect(sent).not.toContain(forbidden);
    }
  });
});

// The gateway waits as long as the executor will run the query.
describe("how long the gateway waits for the executor", () => {
  it("is today's 35 s for a connection with the default limit", () => {
    expect(executorRequestTimeoutMs(null, undefined)).toBe(EXECUTOR_REQUEST_TIMEOUT_MS);
    expect(EXECUTOR_REQUEST_TIMEOUT_MS).toBe(35_000);
  });

  it("follows the connection's limit, or a dashboard's longer request", () => {
    expect(executorRequestTimeoutMs(300, undefined)).toBe(305_000);
    expect(executorRequestTimeoutMs(null, 120_000)).toBe(125_000);
    expect(executorRequestTimeoutMs(300, 120_000)).toBe(305_000);
  });

  it("reads the project's limit for each call", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const maxQuerySeconds = vi.fn(async () => 120);
    const doFetch = vi.fn(async () => jsonResponse(successBody));
    try {
      await invokeExecutionService({ request }, { pool, fetch: doFetch as never, maxQuerySeconds });
      const tile = validateCloudSemanticExecutionRequest({ ...request, timeoutMs: 120_000 });
      maxQuerySeconds.mockResolvedValueOnce(null as never);
      await invokeExecutionService(
        { request: tile },
        { pool, fetch: doFetch as never, maxQuerySeconds },
      );
      expect(maxQuerySeconds).toHaveBeenCalledWith("project-id");
      expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([125_000, 125_000]);
    } finally {
      timeout.mockRestore();
    }
  });
});

describe("execution service compile client", () => {
  it("posts the same envelope to the compile route and reads a compilation", async () => {
    const compilation = {
      sql: "SELECT sum(amount) AS revenue FROM shop.orders",
      parameters: [],
      activationRevision: REVISION,
      preflight: [],
    };
    const doFetch = vi.fn(async () => jsonResponse({ ok: true, compilation }));
    const result = await compileWithExecutionService(
      { request },
      { pool, fetch: doFetch as never, timeoutMs: 1_000 },
    );
    expect(result).toEqual({ ok: true, compilation });
    const [url, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    expect(url.href).toBe("https://executor.internal/v1/semantic-compilations");
    expect(JSON.parse(init.body as string)).toMatchObject({ requestId: REQUEST_ID });
  });

  it("reads rows from the compile route as an invalid answer", async () => {
    const doFetch = vi.fn(async () => jsonResponse(successBody));
    const result = await compileWithExecutionService(
      { request },
      { pool, fetch: doFetch as never, timeoutMs: 1_000 },
    );
    expect(result).toMatchObject({
      ok: false,
      failure: { code: "HQ_CLOUD_EXECUTOR_RESPONSE_INVALID" },
    });
  });
});
