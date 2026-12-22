import { createHash, timingSafeEqual } from "node:crypto";
import {
  CLOUD_CONNECTION_QUERY_PATH,
  CLOUD_EXECUTOR_CAPABILITIES_PATH,
  CloudExecutionContractError,
  cloudExecutorCapabilities,
  DEFAULT_CLOUD_SEMANTIC_EXECUTION_LIMITS,
  MAX_CONNECTION_QUERY_BODY_BYTES,
  parseCloudConnectionQueryRequestBody,
  type CloudConnectionRefusalCode,
  CLOUD_SEMANTIC_COMPILE_PATH,
  parseCloudSemanticCompileRequestBody,
  parseCloudSemanticExecutionRequestBody,
  parseCloudTraceparent,
  semanticFailureHttpStatus,
  type CloudSemanticExecutionRequest,
  type CloudSemanticExecutionResponse,
  type CloudSemanticCompileResponse,
} from "@hypequery-app/execution-contract";
import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from "@hypequery/protocol";
import type { ProtocolSemanticInvocationFailureCategory } from "@hypequery/protocol";
import { SpanKind, SpanStatusCode, context, trace, type Span } from "@opentelemetry/api";
import { ConnectionQueryRefusal, type ConnectionQueryHandler } from "./connection-queries.js";
import { createExecutorLifecycle, type ExecutorLifecycle } from "./lifecycle.js";
import {
  consoleExecutorOperationalLogger,
  writeOperationalLog,
  type ExecutorOperationalLogger,
} from "./operational-logs.js";
import {
  TELEMETRY_ATTRIBUTES,
  contextFromTraceparent,
  executorInstruments,
  executorTracer,
  traceIdOf,
} from "./telemetry.js";

/**
 * Runs one validated invocation. `execution.ts` supplies the real one, and
 * tests inject a fake.
 *
 * Returning the closed response rather than throwing is deliberate: a handler
 * that throws makes "the query was refused" and "the worker is broken"
 * indistinguishable at this layer, and they need different HTTP statuses.
 */
export type SemanticInvocationHandler = (
  request: CloudSemanticExecutionRequest,
  signal: AbortSignal,
) => Promise<CloudSemanticExecutionResponse>;

/**
 * Plans one dataset query exactly as the invocation would, through the
 * same data plane, and returns its SQL instead of running it (decision 0031).
 */
export type SemanticCompileHandler = (
  request: CloudSemanticExecutionRequest,
  signal: AbortSignal,
) => Promise<CloudSemanticCompileResponse>;

/** One of the two semantic routes: how its body is read and who answers it. */
interface SemanticRoute {
  readonly parse: typeof parseCloudSemanticExecutionRequestBody;
  readonly handle: (
    request: CloudSemanticExecutionRequest,
    signal: AbortSignal,
  ) => Promise<CloudSemanticExecutionResponse | CloudSemanticCompileResponse>;
  /** Named in the operational log; an execution leaves it out. */
  readonly operation?: "compile";
}

export interface ExecutorServiceOptions {
  readonly token: string;
  readonly handle: SemanticInvocationHandler;
  /** The compile route (`CLOUD_SEMANTIC_COMPILE_PATH`). Absent: it answers 404. */
  readonly compile?: SemanticCompileHandler;
  /** Reports whether authoritative stores are reachable. */
  readonly ready?: () => Promise<boolean>;
  readonly close?: () => Promise<void>;
  readonly maxBodyBytes?: number;
  /**
   * Requests this instance holds at once, counted from before the body is read:
   * admitted executions plus those waiting for a slot, plus any still being
   * parsed or resolved. Past it the executor refuses without reading a byte of
   * the body, so no stage in front of admission can queue without bound.
   */
  readonly maxInFlight?: number;
  readonly operationalLogger?: ExecutorOperationalLogger;
  /**
   * The app's own read-only queries through a stored connection (decision
   * 0021). Absent: the route answers 404.
   */
  readonly connectionQueries?: Pick<ConnectionQueryHandler, "query">;
  /** Shared with shutdown; one is created when absent. */
  readonly lifecycle?: ExecutorLifecycle;
}

const REFUSAL_STATUS: Record<CloudConnectionRefusalCode, number> = {
  HQ_EXEC_UNAUTHORIZED: 401,
  HQ_EXEC_BODY_INVALID: 400,
  HQ_EXEC_BODY_TOO_LARGE: 413,
  HQ_EXEC_TARGET_NOT_FOUND: 404,
  HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED: 409,
  HQ_EXEC_CONNECTION_UNAVAILABLE: 503,
  HQ_EXEC_DRAINING: 503,
  HQ_EXEC_SATURATED: 503,
  HQ_EXEC_INVOCATION_FAILED: 502,
};

function refusal(code: CloudConnectionRefusalCode) {
  return json({ ok: false, code }, REFUSAL_STATUS[code]);
}

const JSON_HEADERS = { "content-type": "application/json", "cache-control": "no-store" };

/**
 * The hint on every capacity refusal. Short on purpose: slots turn over in the
 * time a query takes, and a caller told to wait longer would leave capacity idle.
 */
export const EXECUTOR_RETRY_AFTER_SECONDS = 1;

/**
 * What the executor answered, kept beside each response it builds so the
 * invocation span and metrics can report outcome and size without re-reading
 * the body.
 */
interface ResponseFacts {
  readonly outcome: string;
  readonly failureCode?: string;
  readonly bytes: number;
  readonly rows?: number;
}

const responseFacts = new WeakMap<Response, ResponseFacts>();

function factsOf(body: unknown, bytes: number): ResponseFacts {
  const envelope = body as
    | {
        readonly ok?: unknown;
        readonly failure?: { readonly category?: unknown; readonly code?: unknown };
        readonly result?: { readonly meta?: { readonly rowCount?: unknown } };
      }
    | null
    | undefined;
  if (envelope?.ok === true) {
    const rows = envelope.result?.meta?.rowCount;
    return { outcome: "success", bytes, ...(typeof rows === "number" ? { rows } : {}) };
  }
  const category = envelope?.failure?.category;
  const code = envelope?.failure?.code;
  return {
    outcome: typeof category === "string" ? category : "unexpected-internal-failure",
    ...(typeof code === "string" ? { failureCode: code } : {}),
    bytes,
  };
}

function json(body: unknown, status: number, headers: Record<string, string> = {}) {
  const text = JSON.stringify(body);
  const response = new Response(text, { status, headers: { ...JSON_HEADERS, ...headers } });
  responseFacts.set(response, factsOf(body, Buffer.byteLength(text)));
  return response;
}

/**
 * Every refusal leaves as a protocol failure, not an ad-hoc error body, with
 * the status its category (or code) is answered with everywhere.
 *
 * The gateway parses one shape. Giving it a second one for "the worker said no
 * before it got as far as executing" would mean two parsers and two chances to
 * disagree about what happened.
 */
function failure(
  category: ProtocolSemanticInvocationFailureCategory,
  code: string,
  options: {
    readonly retryable?: boolean;
    readonly path?: string;
    readonly headers?: Record<string, string>;
  } = {},
) {
  return json(
    {
      ok: false,
      failure: {
        kind: "hypequery-semantic-invocation-failure",
        version: 1,
        category,
        code,
        message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES[category],
        retryable: options.retryable ?? false,
        relist: false,
        ...(options.path === undefined ? {} : { path: options.path }),
      },
    },
    // The status from the table the gateway answers with too.
    semanticFailureHttpStatus({ category, code }),
    options.headers,
  );
}

function tokenDigest(token: string) {
  return createHash("sha256").update(token).digest();
}

/**
 * Reads a request body without letting an oversized one be buffered.
 *
 * `Content-Length` is checked first because it is free, but it is a claim
 * rather than a fact — a chunked request has none, and a lying one is trivial
 * to send. So the stream is also counted as it arrives and aborted the moment
 * it passes the ceiling.
 */
async function readBoundedBody(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isSafeInteger(declared) && declared > maxBytes) {
    throw new CloudExecutionContractError(
      "HQ_EXEC_BODY_TOO_LARGE",
      "$",
      "declared body is too large",
    );
  }
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new CloudExecutionContractError("HQ_EXEC_BODY_TOO_LARGE", "$", "body is too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export interface ExecutorService {
  handle(request: Request): Promise<Response>;
  /** Where the process is: serving, draining or closed, and the work it holds. */
  readonly lifecycle: ExecutorLifecycle;
  /** Stops accepting new invocations; in-flight ones are allowed to finish. */
  drain(): void;
  /** Execution requests being handled now; never health or readiness probes. */
  readonly inFlight: number;
  close(): Promise<void>;
}

/**
 * The executor's HTTP surface: authenticate, validate, admit, delegate.
 *
 * It owns no ClickHouse connection and plans no SQL: the handler behind
 * `handle` does. What it owns is every way a request can be refused before
 * execution.
 */
export function createExecutorService(options: ExecutorServiceOptions): ExecutorService {
  if (
    options.token.length < 32 ||
    options.token.length > 4_096 ||
    /[\s\x00-\x1f\x7f]/.test(options.token)
  ) {
    throw new Error("Executor service token is invalid.");
  }
  const expectedToken = tokenDigest(options.token);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_CLOUD_SEMANTIC_EXECUTION_LIMITS.maxBodyBytes;
  const ready = options.ready ?? (async () => true);
  const operationalLogger = options.operationalLogger ?? consoleExecutorOperationalLogger;
  const maxInFlight = options.maxInFlight ?? Number.POSITIVE_INFINITY;

  const lifecycle = options.lifecycle ?? createExecutorLifecycle();
  const executeRoute: SemanticRoute = {
    parse: parseCloudSemanticExecutionRequestBody,
    handle: options.handle,
  };
  const compileRoute: SemanticRoute | undefined = options.compile
    ? { parse: parseCloudSemanticCompileRequestBody, handle: options.compile, operation: "compile" }
    : undefined;

  function authorized(request: Request): boolean {
    const header = request.headers.get("authorization");
    if (!header?.startsWith("Bearer ")) return false;
    const presented = tokenDigest(header.slice("Bearer ".length));
    return timingSafeEqual(expectedToken, presented);
  }

  /**
   * One invocation in one span, joined to the gateway's trace through the
   * `traceparent` it sent. The span is the active context for everything the
   * handler does, so admission, planning and ClickHouse spans nest under it.
   */
  async function invoke(request: Request, route: SemanticRoute): Promise<Response> {
    const traceparent = request.headers.get("traceparent");
    const parent = contextFromTraceparent(traceparent);
    const span = executorTracer().startSpan(
      "executor.invocation",
      { kind: SpanKind.SERVER, attributes: { "http.request.method": request.method } },
      parent,
    );
    const traceId = traceIdOf(span, parseCloudTraceparent(traceparent)?.traceId ?? null);
    const startedAt = performance.now();
    let response: Response | undefined;
    try {
      response = await context.with(trace.setSpan(parent, span), () =>
        invokeInSpan(request, route, span, traceId),
      );
      return response;
    } finally {
      const facts = response ? responseFacts.get(response) : undefined;
      const outcome = facts?.outcome ?? "unexpected-internal-failure";
      const outcomeAttributes = { [TELEMETRY_ATTRIBUTES.outcome]: outcome };
      const instruments = executorInstruments();
      instruments.invocationDuration.record(
        (performance.now() - startedAt) / 1_000,
        outcomeAttributes,
      );
      span.setAttributes(outcomeAttributes);
      if (facts) {
        instruments.responseSize.record(facts.bytes, outcomeAttributes);
        span.setAttribute(TELEMETRY_ATTRIBUTES.responseSize, facts.bytes);
        if (facts.rows !== undefined) {
          instruments.resultRows.record(facts.rows);
          span.setAttribute(TELEMETRY_ATTRIBUTES.rows, facts.rows);
        }
        if (facts.failureCode) {
          span.setAttribute(TELEMETRY_ATTRIBUTES.failureCode, facts.failureCode);
        }
      }
      if (response) span.setAttribute(TELEMETRY_ATTRIBUTES.statusCode, response.status);
      if (!response || response.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    }
  }

  function refusedForCapacity(reason: "draining" | "in-flight-limit") {
    executorInstruments().admissionRefusals.add(1, {
      [TELEMETRY_ATTRIBUTES.admissionReason]: reason,
    });
    // Before admission, so there is no request id or tenant yet. The stack's
    // metric filter counts these by reason.
    writeOperationalLog("warn", "Executor capacity refused.", {
      event: "executor_capacity_refused",
      reason,
      inFlight: lifecycle.inFlight,
    });
  }

  async function invokeInSpan(
    request: Request,
    route: SemanticRoute,
    span: Span,
    traceId: string | null,
  ): Promise<Response> {
    // Checked before the body is read: a draining instance should cost a
    // rejected connection, not a buffered payload it will not use. Admission
    // starts before the body is consumed too. Otherwise a slow upload is
    // invisible to shutdown and can begin executing after the drain deadline.
    const admission = lifecycle.enter(maxInFlight);
    if (!admission.admitted) {
      refusedForCapacity(admission.reason);
      return admission.reason === "draining"
        ? failure("executor-unavailable", "HQ_EXEC_DRAINING", { retryable: true })
        : failure("executor-unavailable", "HQ_EXEC_SATURATED", {
            retryable: true,
            headers: { "retry-after": String(EXECUTOR_RETRY_AFTER_SECONDS) },
          });
    }
    let invocation: CloudSemanticExecutionRequest | undefined;
    let startedAt = 0;
    try {
      try {
        const body = await readBoundedBody(request, maxBodyBytes);
        invocation = route.parse(body, {
          limits: { maxBodyBytes },
        });
        startedAt = Date.now();
        span.setAttributes({
          [TELEMETRY_ATTRIBUTES.requestId]: invocation.requestId,
          [TELEMETRY_ATTRIBUTES.dataset]: invocation.operation.dataset,
          [TELEMETRY_ATTRIBUTES.activationRevision]: invocation.activationRevision,
        });
      } catch (error) {
        if (error instanceof CloudExecutionContractError) {
          if (error.code === "HQ_EXEC_BODY_TOO_LARGE") {
            return failure("budget-exceeded", error.code, { path: error.path });
          }
          if (error.code === "HQ_EXEC_OPERATION_NOT_HOSTED") {
            // Not `not-found`: the deployment really does declare this target.
            // The app has chosen not to host it, and a caller deserves to be able
            // to tell those apart.
            return failure("unsupported-capability", error.code, { path: error.path });
          }
          if (error.code === "HQ_EXEC_ENVELOPE_INVALID" && error.path === "version") {
            // A gateway on the other side of a rolling deploy (a version-1
            // envelope). Not the caller's fault: retryable, like a draining
            // instance, so the request lands on a matching executor.
            return failure("executor-unavailable", error.code, {
              retryable: true,
              path: error.path,
              headers: { "retry-after": String(EXECUTOR_RETRY_AFTER_SECONDS) },
            });
          }
          return failure("input-invalid", error.code, { path: error.path });
        }
        if (request.signal.aborted) {
          return failure("cancelled", "HQ_EXEC_CLIENT_DISCONNECTED");
        }
        throw error;
      }

      const result = await route.handle(invocation, request.signal);
      operationalLogger({
        event: "executor_invocation_completed",
        ...(route.operation ? { operation: route.operation } : {}),
        requestId: invocation.requestId,
        traceId,
        dataset: invocation.operation.dataset,
        activationRevision: invocation.activationRevision,
        durationMs: Date.now() - startedAt,
        outcomeCategory: result.ok ? "success" : result.failure.category,
        ...(result.ok ? {} : { failureCode: result.failure.code }),
      });
      if (result.ok) return json(result, 200);
      // Every failure with the status the shared table gives it, as the
      // gateway answers it. The handler's own capacity or connection refusal
      // also gets the hint a load balancer and the gateway both understand
      // as "try again shortly".
      return json(
        result,
        semanticFailureHttpStatus(result.failure),
        result.failure.category === "executor-unavailable" && result.failure.retryable
          ? { "retry-after": String(EXECUTOR_RETRY_AFTER_SECONDS) }
          : {},
      );
    } catch (error) {
      if (request.signal.aborted) {
        if (invocation) {
          operationalLogger({
            event: "executor_invocation_completed",
            ...(route.operation ? { operation: route.operation } : {}),
            requestId: invocation.requestId,
            traceId,
            dataset: invocation.operation.dataset,
            activationRevision: invocation.activationRevision,
            durationMs: Date.now() - startedAt,
            outcomeCategory: "cancelled",
            failureCode: "HQ_EXEC_CLIENT_DISCONNECTED",
          });
        }
        return failure("cancelled", "HQ_EXEC_CLIENT_DISCONNECTED");
      }
      if (!invocation) throw error;
      // The redacted projection, never the invocation itself. This log line is
      // the only record of a crash, and it must not become the place customer
      // arguments are retained.
      operationalLogger({
        event: "executor_invocation_failed",
        ...(route.operation ? { operation: route.operation } : {}),
        requestId: invocation.requestId,
        traceId,
        dataset: invocation.operation.dataset,
        activationRevision: invocation.activationRevision,
        durationMs: Date.now() - startedAt,
        outcomeCategory: "unexpected-internal-failure",
        failureCode: "HQ_EXEC_INVOCATION_FAILED",
      });
      return failure("executor-failed", "HQ_EXEC_INVOCATION_FAILED", { retryable: true });
    } finally {
      admission.leave();
    }
  }

  /**
   * A stored-connection query. Counted against the same in-flight
   * ceiling and refused while draining, like an invocation, so this path
   * cannot be used to hold the instance past its shutdown deadline.
   */
  async function connectionQuery(
    request: Request,
    handler: NonNullable<ExecutorServiceOptions["connectionQueries"]>,
  ): Promise<Response> {
    const admission = lifecycle.enter(maxInFlight);
    if (!admission.admitted) {
      return refusal(admission.reason === "draining" ? "HQ_EXEC_DRAINING" : "HQ_EXEC_SATURATED");
    }
    try {
      let body: Uint8Array;
      try {
        body = await readBoundedBody(request, MAX_CONNECTION_QUERY_BODY_BYTES);
      } catch (error) {
        if (error instanceof CloudExecutionContractError) return refusal("HQ_EXEC_BODY_TOO_LARGE");
        throw error;
      }
      try {
        let parsed;
        try {
          parsed = parseCloudConnectionQueryRequestBody(body);
        } catch (error) {
          if (error instanceof CloudExecutionContractError) {
            return refusal(
              error.code === "HQ_EXEC_BODY_TOO_LARGE"
                ? "HQ_EXEC_BODY_TOO_LARGE"
                : "HQ_EXEC_BODY_INVALID",
            );
          }
          throw error;
        }
        return json(await handler.query(parsed, request.signal), 200);
      } catch (error) {
        if (error instanceof ConnectionQueryRefusal) return refusal(error.code);
        // Never the error itself: it can carry a host name or a provider message.
        return refusal("HQ_EXEC_INVOCATION_FAILED");
      }
    } finally {
      admission.leave();
    }
  }

  return {
    async handle(request: Request): Promise<Response> {
      const url = new URL(request.url);

      // Liveness answers before authentication: a platform health checker holds
      // no service credential, and a process that cannot say "I am running"
      // without one cannot be restarted automatically when it wedges.
      if (url.pathname === "/healthz") {
        if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
        return json({ status: "ok" }, 200);
      }

      if (url.pathname === "/readyz") {
        if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
        if (lifecycle.phase !== "serving") return json({ status: "draining" }, 503);
        let healthy: boolean;
        try {
          healthy = await ready();
        } catch {
          healthy = false;
        }
        return json({ status: healthy ? "ready" : "unavailable" }, healthy ? 200 : 503);
      }

      if (!authorized(request)) {
        // No `WWW-Authenticate`: this endpoint is internal, and there is no
        // interactive client to guide through a challenge.
        return failure("unauthenticated", "HQ_EXEC_UNAUTHORIZED");
      }

      // What this build runs, so the web offers no field it would refuse.
      if (url.pathname === CLOUD_EXECUTOR_CAPABILITIES_PATH) {
        if (request.method !== "GET") return json({ error: "Method not allowed." }, 405);
        return json(cloudExecutorCapabilities(), 200);
      }

      if (url.pathname === "/v1/semantic-invocations") {
        if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
        return invoke(request, executeRoute);
      }

      if (compileRoute && url.pathname === CLOUD_SEMANTIC_COMPILE_PATH) {
        if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
        return invoke(request, compileRoute);
      }

      const connectionQueries = options.connectionQueries;
      if (connectionQueries && url.pathname === CLOUD_CONNECTION_QUERY_PATH) {
        if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
        return connectionQuery(request, connectionQueries);
      }

      return failure("not-found", "HQ_EXEC_NOT_FOUND");
    },

    lifecycle,

    drain() {
      lifecycle.drain();
    },

    get inFlight() {
      return lifecycle.inFlight;
    },

    async close() {
      lifecycle.drain();
      try {
        await options.close?.();
      } finally {
        lifecycle.close();
      }
    },
  };
}
