import {
  CLOUD_SEMANTIC_COMPILE_PATH,
  CloudExecutionContractError,
  executionDeadlineMs,
  validateCloudSemanticCompileResponse,
  validateCloudSemanticExecutionResponse,
  type CloudSemanticCompileResponse,
  type CloudSemanticExecutionRequest,
  type CloudSemanticExecutionResponse,
} from "@hypequery-app/execution-contract";
import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from "@hypequery/protocol";
import type { ProtocolSemanticInvocationFailureCategory } from "@hypequery/protocol";
import { startExecutorCall } from "@/lib/telemetry/gateway";
import {
  ExecutorNotConfiguredError,
  resolveExecutionPool,
  type ExecutionPool,
} from "./executor-destination";

/** How long past the executor's deadline the gateway waits, for its cancellation envelope. */
export const EXECUTOR_RESPONSE_MARGIN_MS = 5_000;

/** Allows the executor's default 30s query deadline to return its cancellation envelope. */
export const EXECUTOR_REQUEST_TIMEOUT_MS = 30_000 + EXECUTOR_RESPONSE_MARGIN_MS;

/**
 * How long the gateway waits for one execution: the executor's own
 * deadline for it (the connection's maximum query time, or a dashboard's
 * longer request) plus the margin. 35 s for a connection with the default.
 */
export function executorRequestTimeoutMs(
  maxQuerySeconds: number | null,
  requestedTimeoutMs: number | undefined,
): number {
  return executionDeadlineMs(maxQuerySeconds, requestedTimeoutMs) + EXECUTOR_RESPONSE_MARGIN_MS;
}

/**
 * A result envelope is rows plus meta. This bounds what the gateway will read
 * back before the executor's own response ceiling exists, so a runaway worker
 * cannot make the control plane buffer without limit.
 */
export const EXECUTOR_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

type Failed = Extract<CloudSemanticExecutionResponse, { ok: false }>;

function failure(
  category: ProtocolSemanticInvocationFailureCategory,
  code: string,
  retryable: boolean,
): Failed {
  return Object.freeze({
    ok: false as const,
    failure: Object.freeze({
      kind: "hypequery-semantic-invocation-failure" as const,
      version: 1 as const,
      category,
      code,
      message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES[category],
      retryable,
      relist: false,
    }),
  });
}

async function readBoundedResponse(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (!chunk.value) continue;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        throw new CloudExecutionContractError(
          "HQ_EXEC_BODY_TOO_LARGE",
          "$",
          "executor response is too large",
        );
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

/** What a caller that went away gets: the request was cancelled, not failed. */
export function executionCancelled(): CloudSemanticExecutionResponse {
  return failure("cancelled", "HQ_CLOUD_EXECUTOR_CANCELLED", false);
}

export interface ExecutorInvocationInput {
  readonly request: CloudSemanticExecutionRequest;
  readonly traceparent?: string;
  readonly signal?: AbortSignal;
}

export interface ExecutorClientDependencies {
  readonly pool?: ExecutionPool;
  readonly fetch?: typeof globalThis.fetch;
  /** Overrides the timeout derived from the connection's maximum query time. */
  readonly timeoutMs?: number;
  /** The project's maximum query time in seconds. Read from the app's state by default. */
  readonly maxQuerySeconds?: (projectId: string) => Promise<number | null>;
  readonly maxResponseBytes?: number;
}

async function defaultMaxQuerySeconds(projectId: string) {
  const { connectionMaxQuerySeconds } = await import("./query-time-limit");
  return connectionMaxQuerySeconds(projectId);
}

/**
 * Sends one invocation to the execution service and returns a closed envelope.
 *
 * Never throws for an execution outcome. Every way this can go wrong — the
 * worker is down, the response is truncated, the body is not a valid envelope,
 * the caller disconnected — becomes a protocol failure, because the gateway's
 * job is to forward one shape to the customer and a thrown error would give it
 * a second path to translate.
 *
 * **There is no automatic retry.** Decision 0008 is explicit: a lost response
 * is not evidence that ClickHouse did not run the query. The caller gets a
 * retryable failure and the request id, and decides for itself.
 */
export async function invokeExecutionService(
  input: ExecutorInvocationInput,
  dependencies: ExecutorClientDependencies = {},
): Promise<CloudSemanticExecutionResponse> {
  // One client span per call; its context is the `traceparent` the executor
  // continues, so the executor's spans nest under this call.
  const call = startExecutorCall({
    requestId: input.request.requestId,
    ...(input.traceparent ? { traceparent: input.traceparent } : {}),
  });
  const observed: { status?: number; bytes?: number } = {};
  let result: CloudSemanticExecutionResponse | undefined;
  let outcome = "unexpected-internal-failure";
  try {
    result = await sendToExecutor(
      call.traceparent ? { ...input, traceparent: call.traceparent } : input,
      dependencies,
      observed,
      EXECUTE_ROUTE,
    );
    outcome = result.ok ? "success" : result.failure.category;
    return result;
  } catch (error) {
    if (error instanceof ExecutorNotConfiguredError) outcome = "configuration-invalid";
    throw error;
  } finally {
    call.end({
      outcome,
      ...(result && !result.ok ? { failureCode: result.failure.code } : {}),
      ...observed,
    });
  }
}

/** Where an envelope goes on the executor, and how its answer is read. */
interface ExecutorRoute<R> {
  readonly path: string;
  readonly validate: (body: unknown) => R;
}

const EXECUTE_ROUTE: ExecutorRoute<CloudSemanticExecutionResponse> = {
  path: "v1/semantic-invocations",
  validate: validateCloudSemanticExecutionResponse,
};

const COMPILE_ROUTE: ExecutorRoute<CloudSemanticCompileResponse> = {
  path: CLOUD_SEMANTIC_COMPILE_PATH.replace(/^\//, ""),
  validate: validateCloudSemanticCompileResponse,
};

/**
 * The SQL the executor would run for one dataset query, planned through
 * the same data plane as `invokeExecutionService` and run nowhere (decision
 * 0031). Never throws for an outcome, like an execution. Only the app's own
 * routes for members who may see SQL call it; nothing forwards its answer to
 * an embed, an API key or an end user.
 */
export async function compileWithExecutionService(
  input: ExecutorInvocationInput,
  dependencies: ExecutorClientDependencies = {},
): Promise<CloudSemanticCompileResponse> {
  return sendToExecutor(input, dependencies, {}, COMPILE_ROUTE);
}

async function sendToExecutor<R>(
  input: ExecutorInvocationInput,
  dependencies: ExecutorClientDependencies,
  observed: { status?: number; bytes?: number },
  route: ExecutorRoute<R>,
): Promise<R | Failed> {
  const pool = dependencies.pool ?? resolveExecutionPool(input.request.target);
  const doFetch = dependencies.fetch ?? globalThis.fetch;
  // Not a hard-coded 30 s: the executor runs a query for the connection's own
  // limit (or a dashboard's longer request), so the gateway waits as long.
  const timeoutMs =
    dependencies.timeoutMs ??
    executorRequestTimeoutMs(
      await (dependencies.maxQuerySeconds ?? defaultMaxQuerySeconds)(
        input.request.target.projectId,
      ),
      input.request.timeoutMs,
    );
  const maxResponseBytes = dependencies.maxResponseBytes ?? EXECUTOR_MAX_RESPONSE_BYTES;

  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const endpoint = new URL(route.path, `${pool.url.href.replace(/\/?$/, "/")}`);

  let response: Response;
  try {
    response = await doFetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${pool.token}`,
        "content-type": "application/json",
        ...(input.traceparent ? { traceparent: input.traceparent } : {}),
      },
      body: JSON.stringify(input.request),
      signal,
      // No redirects: the destination is resolved server-side and a 3xx would
      // be an executor telling the gateway where to send a principal and a
      // tenant. That is precisely what must not be negotiable over the wire.
      redirect: "error",
    });
  } catch {
    if (input.signal?.aborted) {
      return failure("cancelled", "HQ_CLOUD_EXECUTOR_CANCELLED", false);
    }
    if (timeout.aborted) {
      return failure("executor-unavailable", "HQ_CLOUD_EXECUTOR_TIMEOUT", true);
    }
    // The transport error is deliberately not logged here: it can carry the
    // internal hostname, and the caller's audit record already has the id.
    return failure("executor-unavailable", "HQ_CLOUD_EXECUTOR_UNREACHABLE", true);
  }

  observed.status = response.status;
  let body: string;
  try {
    body = await readBoundedResponse(response, maxResponseBytes);
    observed.bytes = Buffer.byteLength(body);
  } catch (error) {
    if (error instanceof CloudExecutionContractError && error.code === "HQ_EXEC_BODY_TOO_LARGE") {
      return failure("output-invalid", "HQ_CLOUD_EXECUTOR_RESPONSE_TOO_LARGE", false);
    }
    if (input.signal?.aborted) {
      return failure("cancelled", "HQ_CLOUD_EXECUTOR_CANCELLED", false);
    }
    if (timeout.aborted) {
      return failure("executor-unavailable", "HQ_CLOUD_EXECUTOR_TIMEOUT", true);
    }
    return failure("executor-unavailable", "HQ_CLOUD_EXECUTOR_UNREACHABLE", true);
  }

  // A 5xx with no parseable body is a proxy or a crashed worker rather than a
  // refusal the executor authored, and the two must not look alike.
  try {
    return route.validate(JSON.parse(body));
  } catch {
    return response.status >= 500
      ? failure("executor-unavailable", "HQ_CLOUD_EXECUTOR_UNAVAILABLE", true)
      : failure("output-invalid", "HQ_CLOUD_EXECUTOR_RESPONSE_INVALID", false);
  }
}
