import type { MCPToolExecutor } from "@hypequery/mcp";
import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from "@hypequery/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordGatewayRequestInput } from "./store";

/**
 * Request history is best-effort. For every REST and MCP dataset
 * outcome, whatever the log store does, the customer receives the same bounded
 * response, the store receives at most one row per request ID, and a lost row
 * is counted rather than silently absent.
 *
 * Unlike the route and MCP unit tests, the real gateway recorder, recorder, and
 * deadline run here. Only persistence is replaced, by an in-memory table with
 * the same request-ID primary key and conflict rule as `recordGatewayRequest`.
 */

const mocks = vi.hoisted(() => ({
  acquire: vi.fn(),
  dispatchDatasetRequest: vi.fn(),
  getSession: vi.fn(),
  readActiveDeploymentContract: vi.fn(),
  recordGatewayRequest: vi.fn(),
  recordBillableUsage: vi.fn(async () => undefined),
  resolveDeploymentTargetAccess: vi.fn(),
}));

vi.mock("./store", () => ({ recordGatewayRequest: mocks.recordGatewayRequest }));
vi.mock("@/lib/usage-metering/recorder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/usage-metering/recorder")>()),
  recordBillableUsage: mocks.recordBillableUsage,
}));
vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/control-plane/access", () => ({
  resolveDeploymentTargetAccess: mocks.resolveDeploymentTargetAccess,
}));
vi.mock("@/lib/limits/shared-limiter", () => ({
  gatewayExecutionLimiter: { acquire: mocks.acquire },
  datasetExecutionLimiter: { acquire: mocks.acquire },
}));
vi.mock("@/lib/gateway-credentials/store", () => ({
  authenticateGatewayCredential: vi.fn(),
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.readActiveDeploymentContract,
}));
vi.mock("@/lib/gateway/dataset-dispatch", () => ({
  dispatchDatasetRequest: mocks.dispatchDatasetRequest,
}));

import { POST } from "@/app/api/gateway/[project]/execute/[...path]/route";
import { createRemoteMcpExecutor } from "@/lib/mcp/execution";
import { REQUEST_LOG_COMPLETION_TIMEOUT_MS } from "./deadline";
import { createGatewayInvocationRecord } from "./gateway-recorder";
import { NOT_A_MEMBER } from "@/lib/dataset-access/member";
import {
  gatewayInvocationMetricSnapshot,
  resetGatewayInvocationMetricsForTest,
} from "./operational";

type StoreMode = "persists" | "rejects" | "never-settles";
const STORE_MODES: readonly StoreMode[] = ["persists", "rejects", "never-settles"];

/** Rows keyed by request ID, mirroring the table's primary key. */
let rows: Map<string, RecordGatewayRequestInput>;

function arrangeStore(mode: StoreMode) {
  mocks.recordGatewayRequest.mockImplementation(async (input: RecordGatewayRequestInput) => {
    if (mode === "rejects") throw new Error("postgres password=secret is unavailable");
    if (mode === "never-settles") return new Promise<void>(() => undefined);
    // `onConflictDoNothing({ target: requestId })`: a retry keeps the first row.
    if (!rows.has(input.requestId)) rows.set(input.requestId, input);
  });
}

/**
 * Runs one customer call and proves how long logging may hold it open. A store
 * that never settles must release the response at the deadline, not before and
 * not after; any other store must not hold it at all.
 */
async function settle<T>(mode: StoreMode, run: () => Promise<T>): Promise<T> {
  if (mode !== "never-settles") return run();
  // Only the deadline's timers are faked: the executor client's own
  // AbortSignal.timeout keeps real time, so a timeout scenario still reaches
  // the recorder on its own.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const done = vi.fn();
    const pending = run().then((value) => {
      done();
      return value;
    });
    // Not vi.waitFor: under fake timers it advances them, spending the deadline.
    const giveUpAt = performance.now() + 2_000;
    while (mocks.recordGatewayRequest.mock.calls.length === 0) {
      if (performance.now() > giveUpAt) throw new Error("The recorder was never reached.");
      await new Promise((resolve) => setImmediate(resolve));
    }
    await vi.advanceTimersByTimeAsync(REQUEST_LOG_COMPLETION_TIMEOUT_MS - 1);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledOnce();
    return await pending;
  } finally {
    vi.useRealTimers();
  }
}

function expectHistory(mode: StoreMode, expected: Partial<RecordGatewayRequestInput>) {
  expect(mocks.recordGatewayRequest).toHaveBeenCalledTimes(1);
  const attempted = mocks.recordGatewayRequest.mock.calls[0]![0] as RecordGatewayRequestInput;
  expect(attempted).toMatchObject(expected);
  expect(rows.size).toBe(mode === "persists" ? 1 : 0);
  if (mode === "persists") expect(rows.get(attempted.requestId)).toBe(attempted);
  expect(gatewayInvocationMetricSnapshot()).toEqual({
    droppedRecords: mode === "persists" ? 0 : 1,
    activeRecords: 0,
  });
  return attempted;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetGatewayInvocationMetricsForTest();
  rows = new Map();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("REST request history", () => {
  const REVISION = "a".repeat(64);
  const context = {
    params: Promise.resolve({
      project: "acme:analytics",
      path: ["api", "analytics", "orders"],
    }),
  };

  function request(signal?: AbortSignal) {
    return new Request(
      "https://cloud.hypequery.com/api/gateway/acme%3Aanalytics/execute/api/analytics/orders",
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://cloud.hypequery.com" },
        body: JSON.stringify({ measures: ["revenue"] }),
        ...(signal ? { signal } : {}),
      },
    );
  }

  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.hypequery.com");
    mocks.getSession.mockResolvedValue({ user: { id: "user-id" } });
    mocks.resolveDeploymentTargetAccess.mockResolvedValue({
      projectId: "project-id",
      organizationId: "organization-id",
    });
    mocks.acquire.mockReturnValue({ allowed: true, release: vi.fn() });
    mocks.readActiveDeploymentContract.mockResolvedValue({
      activationRevision: REVISION,
      releaseIdentity: "release-7",
      deployment: {
        kind: "hypequery-deployment",
        version: 2,
        datasets: [{ name: "orders", endpoint: { path: "/api/analytics/orders" } }],
      },
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** A dispatch that reports a closed semantic failure, as the real one does. */
  function failWith(category: string, code: string, status: number) {
    mocks.dispatchDatasetRequest.mockImplementation(async ({ onOutcome }) => {
      onOutcome({ outcomeCategory: category, failureCode: code });
      return Response.json({ error: { code, category } }, { status });
    });
  }

  const cases: ReadonlyArray<{
    readonly name: string;
    readonly arrange: () => AbortController | void;
    readonly status: number;
    readonly outcomeCategory: string;
    readonly failureCode?: string;
  }> = [
    {
      name: "success",
      arrange: () => {
        mocks.dispatchDatasetRequest.mockImplementation(async ({ onOutcome }) => {
          onOutcome({ outcomeCategory: "success", responseRows: 1 });
          return Response.json({ data: [{ revenue: 100 }], meta: { rowCount: 1 } });
        });
      },
      status: 200,
      outcomeCategory: "success",
    },
    {
      name: "capacity refusal",
      arrange: () => {
        mocks.acquire.mockReturnValue({ allowed: false, retryAfterSeconds: 3 });
      },
      status: 429,
      outcomeCategory: "gateway-capacity",
    },
    {
      name: "policy refusal",
      arrange: () => failWith("forbidden", "HQ_SEMANTIC_FORBIDDEN", 403),
      status: 403,
      outcomeCategory: "forbidden",
      failureCode: "HQ_SEMANTIC_FORBIDDEN",
    },
    {
      name: "executor timeout",
      arrange: () => failWith("executor-unavailable", "HQ_CLOUD_EXECUTOR_TIMEOUT", 503),
      status: 503,
      outcomeCategory: "executor-unavailable",
      failureCode: "HQ_CLOUD_EXECUTOR_TIMEOUT",
    },
    {
      name: "client disconnect",
      arrange: () => {
        const disconnect = new AbortController();
        mocks.dispatchDatasetRequest.mockImplementation(
          ({ request: incoming, onOutcome }) =>
            new Promise<Response>((resolve) => {
              incoming.signal.addEventListener("abort", () => {
                onOutcome({
                  outcomeCategory: "cancelled",
                  failureCode: "HQ_CLOUD_EXECUTOR_CANCELLED",
                });
                resolve(Response.json({ error: { category: "cancelled" } }, { status: 499 }));
              });
              disconnect.abort();
            }),
        );
        return disconnect;
      },
      status: 499,
      outcomeCategory: "cancelled",
      failureCode: "HQ_CLOUD_EXECUTOR_CANCELLED",
    },
  ];

  for (const scenario of cases) {
    for (const mode of STORE_MODES) {
      it(`${scenario.name} when the log store ${mode}`, async () => {
        arrangeStore(mode);
        const disconnect = scenario.arrange();

        const response = await settle(mode, () => POST(request(disconnect?.signal), context));

        expect(response.status).toBe(scenario.status);
        const requestId = response.headers.get("x-hypequery-request-id");
        expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
        // The customer body is intact: logging measured a clone, never the original.
        await expect(response.json()).resolves.toBeTypeOf("object");
        expectHistory(mode, {
          requestId: requestId!,
          transport: "rest",
          status: scenario.status,
          outcomeCategory: scenario.outcomeCategory as never,
          ...(scenario.failureCode ? { failureCode: scenario.failureCode } : {}),
        });
        expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
          "password=secret",
        );
      });
    }
  }
});

describe("MCP request history", () => {
  const activationRevision = "b".repeat(64);
  const discovery: MCPToolExecutor = {
    listTools: vi.fn(async () => ({ tools: [] })),
    callTool: vi.fn(async () => ({ content: [] })),
    listPrompts: vi.fn(async () => ({ prompts: [] })),
    getPrompt: vi.fn(async () => ({ messages: [] })),
    getManifestHash: () => "manifest",
  };
  const pool = {
    name: "default",
    url: new URL("https://executor.internal"),
    token: "executor-token-that-is-long-enough-to-pass",
  };

  function executorFailure(
    category: keyof typeof PROTOCOL_SEMANTIC_FAILURE_MESSAGES,
    code: string,
  ) {
    return Response.json({
      ok: false,
      failure: {
        kind: "hypequery-semantic-invocation-failure",
        version: 1,
        category,
        code,
        message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES[category],
        retryable: category === "executor-unavailable",
        relist: false,
      },
    });
  }

  /** Resolves only when the executor call is aborted, like a stalled executor. */
  function hangUntilAborted(_url: unknown, init: RequestInit) {
    return new Promise<Response>((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  }

  function executorFor(
    fetch: typeof globalThis.fetch,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ) {
    return createRemoteMcpExecutor(
      discovery,
      {
        activationRevision,
        principal: { subject: "credential-id", roles: ["analyst"], scopes: ["mcp:invoke"] },
        limiterIdentity: "credential:project-1:credential-id",
        datasetAccess: NOT_A_MEMBER,
        projectId: "project-1",
        limiter: { acquire: async () => ({ allowed: true as const, release: () => undefined }) },
        ...(options.signal ? { signal: options.signal } : {}),
        createInvocation: ({ requestId, traceId, datasetName }) =>
          createGatewayInvocationRecord({
            requestId,
            traceId,
            projectId: "project-id",
            transport: "mcp",
            operation: "dataset-query",
            datasetName,
            activationRevision,
            method: "MCP",
            path: "/query_dataset",
            cacheStatus: "not-applicable",
            actorKind: "credential",
            actorId: "credential-id",
          }),
      },
      { pool, fetch, ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) },
    );
  }

  const cases: ReadonlyArray<{
    readonly name: string;
    readonly executor: () => { executor: MCPToolExecutor; afterCall?: () => void };
    readonly status: number;
    readonly outcomeCategory: string;
    readonly failureCode?: string;
    readonly isError: boolean;
  }> = [
    {
      name: "success",
      executor: () => ({
        executor: executorFor(
          vi.fn(async () =>
            Response.json({
              ok: true,
              result: {
                kind: "hypequery-semantic-invocation-result",
                version: 1,
                activationRevision,
                data: [{ revenue: "100" }],
                meta: { rowCount: 1 },
              },
            }),
          ) as never,
        ),
      }),
      status: 200,
      outcomeCategory: "success",
      isError: false,
    },
    {
      name: "capacity refusal",
      executor: () => ({
        executor: executorFor(
          vi.fn(async () => executorFailure("executor-unavailable", "HQ_EXEC_DRAINING")) as never,
        ),
      }),
      status: 503,
      outcomeCategory: "executor-unavailable",
      failureCode: "HQ_EXEC_DRAINING",
      isError: true,
    },
    {
      name: "policy refusal",
      executor: () => ({
        executor: executorFor(
          vi.fn(async () => executorFailure("forbidden", "HQ_SEMANTIC_FORBIDDEN")) as never,
        ),
      }),
      status: 403,
      outcomeCategory: "forbidden",
      failureCode: "HQ_SEMANTIC_FORBIDDEN",
      isError: true,
    },
    {
      name: "executor timeout",
      executor: () => ({
        executor: executorFor(vi.fn(hangUntilAborted) as never, { timeoutMs: 20 }),
      }),
      status: 503,
      outcomeCategory: "executor-unavailable",
      failureCode: "HQ_CLOUD_EXECUTOR_TIMEOUT",
      isError: true,
    },
    {
      name: "client disconnect",
      executor: () => {
        const disconnect = new AbortController();
        const fetch = vi.fn((url: unknown, init: RequestInit) => {
          const pending = hangUntilAborted(url, init);
          disconnect.abort();
          return pending;
        });
        return { executor: executorFor(fetch as never, { signal: disconnect.signal }) };
      },
      status: 499,
      outcomeCategory: "cancelled",
      failureCode: "HQ_CLOUD_EXECUTOR_CANCELLED",
      isError: true,
    },
  ];

  for (const scenario of cases) {
    for (const mode of STORE_MODES) {
      it(`${scenario.name} when the log store ${mode}`, async () => {
        arrangeStore(mode);
        const { executor } = scenario.executor();

        const result = await settle(mode, () =>
          executor.callTool("query_dataset", { dataset: "orders", measures: ["revenue"] }),
        );

        expect(Boolean(result.isError)).toBe(scenario.isError);
        if (scenario.failureCode) {
          // The agent gets Core's MCP error envelope; the app's own category and
          // code are what the request log keeps (below).
          expect(result.structuredContent).toMatchObject({
            error: { code: expect.stringMatching(/^MCP_/) },
          });
        }
        expectHistory(mode, {
          transport: "mcp",
          datasetName: "orders",
          status: scenario.status,
          outcomeCategory: scenario.outcomeCategory as never,
          ...(scenario.failureCode ? { failureCode: scenario.failureCode } : {}),
        });
        expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
          "password=secret",
        );
      });
    }
  }
});
