import {
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  context,
  metrics,
  trace,
  type Context,
  type Histogram,
  type MeterProvider,
  type Span,
} from "@opentelemetry/api";
import {
  childCloudTraceContext,
  createCloudTraceContext,
  formatCloudTraceparent,
  parseCloudTraceparent,
  type CloudTraceContext,
} from "@hypequery-app/execution-contract";

/**
 * The gateway's spans and metrics.
 *
 * Written against the OpenTelemetry API only: with no SDK registered (tests,
 * local development, or no `OTEL_EXPORTER_OTLP_ENDPOINT`), spans and
 * instruments are no-ops and correlation falls back to the W3C ids this module
 * generates itself, exactly as before tracing existed. `instrumentation.ts`
 * registers the exporting SDK.
 *
 * Attributes are an allow-list of operational identifiers: request, trace and
 * the app's row ids, transport, dataset names, outcome categories, statuses,
 * durations and sizes. Never credentials, request bodies, semantic arguments,
 * prompts, SQL or result rows.
 */
export const GATEWAY_INSTRUMENTATION_SCOPE = "@hypequery-app/web";

export const GATEWAY_ATTRIBUTES = Object.freeze({
  requestId: "hypequery.request_id",
  transport: "hypequery.transport",
  projectId: "hypequery.project_id",
  draft: "hypequery.draft",
  dataset: "hypequery.dataset",
  outcome: "hypequery.outcome",
  failureCode: "hypequery.failure_code",
  statusCode: "http.response.status_code",
  responseSize: "http.response.body.size",
});

function tracer() {
  return trace.getTracer(GATEWAY_INSTRUMENTATION_SCOPE);
}

function remoteContext(parent: CloudTraceContext | null): Context {
  if (!parent) return ROOT_CONTEXT;
  return trace.setSpanContext(ROOT_CONTEXT, {
    traceId: parent.traceId,
    spanId: parent.spanId,
    traceFlags: Number.parseInt(parent.traceFlags, 16),
    isRemote: true,
  });
}

function cloudContextOf(span: Span | undefined): CloudTraceContext | null {
  const spanContext = span?.spanContext();
  return spanContext
    ? formatCloudTraceparent(spanContext.traceId, spanContext.spanId, spanContext.traceFlags)
    : null;
}

/**
 * The correlation a new span should advertise: its own ids when an SDK made
 * it, otherwise a fresh span id in the parent's trace, otherwise a new trace.
 * A no-op tracer hands back the parent's own span context, which must not be
 * forwarded as if it were ours.
 */
function correlationFor(span: Span, parent: Context): CloudTraceContext {
  const own = cloudContextOf(span);
  const parentContext = cloudContextOf(trace.getSpan(parent));
  if (own && own.spanId !== parentContext?.spanId) return own;
  return parentContext ? childCloudTraceContext(parentContext) : createCloudTraceContext();
}

export interface GatewayTrace {
  readonly traceId: string;
  /** Returned to the caller and continued by the executor call. */
  readonly traceparent: string;
  /**
   * Runs one invocation with this span active and ends the span when it
   * settles, so the executor call and the request record nest under it.
   */
  run<T>(fn: () => Promise<T>, statusOf?: (value: T) => number | undefined): Promise<T>;
}

/**
 * Starts the span for one authenticated gateway invocation (REST execute or
 * MCP `query_dataset`).
 *
 * Its parent is the platform's request span when one is active (Next.js
 * creates it when tracing runs); otherwise the caller's `traceparent`, so a
 * customer's trace continues into the app. The trace id is correlation only:
 * the request id stays server-generated, and nothing is authorized by it.
 */
export function startGatewayTrace(input: {
  readonly transport: "rest" | "mcp";
  readonly requestId: string;
  readonly projectId: string;
  readonly draft: boolean;
  readonly incomingTraceparent?: string | null;
}): GatewayTrace {
  const active = context.active();
  const platformSpan = trace.getSpanContext(active) !== undefined;
  const parent = platformSpan
    ? active
    : remoteContext(parseCloudTraceparent(input.incomingTraceparent));
  const span = tracer().startSpan(
    "hypequery.gateway.invocation",
    {
      kind: platformSpan ? SpanKind.INTERNAL : SpanKind.SERVER,
      attributes: {
        [GATEWAY_ATTRIBUTES.requestId]: input.requestId,
        [GATEWAY_ATTRIBUTES.transport]: input.transport,
        [GATEWAY_ATTRIBUTES.projectId]: input.projectId,
        [GATEWAY_ATTRIBUTES.draft]: input.draft,
      },
    },
    parent,
  );
  const correlation = correlationFor(span, parent);
  return Object.freeze({
    traceId: correlation.traceId,
    traceparent: correlation.traceparent,
    async run<T>(fn: () => Promise<T>, statusOf?: (value: T) => number | undefined) {
      try {
        const value = await context.with(trace.setSpan(parent, span), fn);
        const status = statusOf?.(value);
        if (status !== undefined) {
          span.setAttribute(GATEWAY_ATTRIBUTES.statusCode, status);
          if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
        }
        return value;
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        span.setAttribute("error.type", error instanceof Error ? error.name : "unknown");
        throw error;
      } finally {
        span.end();
        scheduleTelemetryFlush();
      }
    },
  });
}

/**
 * Annotates the active gateway span with the invocation's closed outcome.
 * Called by the request recorder, which is where every path's outcome meets.
 */
export function annotateGatewayOutcome(outcome: {
  readonly outcomeCategory: string;
  readonly failureCode?: string | null;
  readonly datasetName?: string | null;
}) {
  const span = trace.getActiveSpan();
  if (!span) return;
  span.setAttribute(GATEWAY_ATTRIBUTES.outcome, outcome.outcomeCategory);
  if (outcome.failureCode) span.setAttribute(GATEWAY_ATTRIBUTES.failureCode, outcome.failureCode);
  if (outcome.datasetName) span.setAttribute(GATEWAY_ATTRIBUTES.dataset, outcome.datasetName);
}

interface GatewayInstruments {
  readonly requestDuration: Histogram;
  readonly executorDuration: Histogram;
  readonly executorResponseSize: Histogram;
}

const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 35, 60];
const SIZE_BUCKETS = [256, 1_024, 4_096, 16_384, 65_536, 262_144, 1_048_576, 4_194_304, 8_388_608];

let cached:
  { readonly provider: MeterProvider; readonly instruments: GatewayInstruments } | undefined;

/** Resolved per call: the metrics API has no proxy, so an early meter would stay a no-op. */
function instruments(): GatewayInstruments {
  const provider = metrics.getMeterProvider();
  if (cached?.provider === provider) return cached.instruments;
  const meter = provider.getMeter(GATEWAY_INSTRUMENTATION_SCOPE);
  const created: GatewayInstruments = Object.freeze({
    requestDuration: meter.createHistogram("hypequery.gateway.request.duration", {
      description: "Authenticated gateway invocations, by transport and outcome.",
      unit: "s",
      advice: { explicitBucketBoundaries: DURATION_BUCKETS },
    }),
    executorDuration: meter.createHistogram("hypequery.gateway.executor.duration", {
      description: "Gateway-to-executor calls, by outcome.",
      unit: "s",
      advice: { explicitBucketBoundaries: DURATION_BUCKETS },
    }),
    executorResponseSize: meter.createHistogram("hypequery.gateway.executor.response.size", {
      description: "Bytes the gateway read back from the executor.",
      unit: "By",
      advice: { explicitBucketBoundaries: SIZE_BUCKETS },
    }),
  });
  cached = { provider, instruments: created };
  return created;
}

/** One finished gateway invocation. Labels are closed sets, never ids. */
export function recordGatewayRequest(input: {
  readonly transport: "rest" | "mcp";
  readonly draft: boolean;
  readonly status: number;
  readonly outcomeCategory: string;
  readonly durationSeconds: number;
}) {
  instruments().requestDuration.record(input.durationSeconds, {
    [GATEWAY_ATTRIBUTES.transport]: input.transport,
    [GATEWAY_ATTRIBUTES.draft]: input.draft,
    [GATEWAY_ATTRIBUTES.outcome]: input.outcomeCategory,
    [GATEWAY_ATTRIBUTES.statusCode]: input.status,
  });
}

export interface ExecutorCall {
  /** The `traceparent` to send: this call's span, so the executor's spans nest under it. */
  readonly traceparent: string | undefined;
  end(result: {
    readonly outcome: string;
    readonly failureCode?: string;
    readonly status?: number;
    readonly bytes?: number;
  }): void;
}

/**
 * A client span around one gateway-to-executor call.
 *
 * The parent is the active gateway span when tracing runs, otherwise the
 * correlation the caller passed in. With no SDK, the caller's `traceparent` is
 * forwarded unchanged, as it always was.
 */
export function startExecutorCall(input: {
  readonly requestId: string;
  readonly traceparent?: string;
}): ExecutorCall {
  const active = context.active();
  const parent =
    trace.getSpanContext(active) !== undefined
      ? active
      : remoteContext(parseCloudTraceparent(input.traceparent));
  const span = tracer().startSpan(
    "hypequery.executor.call",
    {
      kind: SpanKind.CLIENT,
      attributes: {
        [GATEWAY_ATTRIBUTES.requestId]: input.requestId,
        "http.request.method": "POST",
      },
    },
    parent,
  );
  const own = cloudContextOf(span);
  const parentSpanId = trace.getSpanContext(parent)?.spanId;
  const startedAt = performance.now();
  let ended = false;
  return {
    traceparent: own && own.spanId !== parentSpanId ? own.traceparent : input.traceparent,
    end(result) {
      if (ended) return;
      ended = true;
      const outcome = { [GATEWAY_ATTRIBUTES.outcome]: result.outcome };
      const recorded = instruments();
      recorded.executorDuration.record((performance.now() - startedAt) / 1_000, outcome);
      span.setAttributes(outcome);
      if (result.failureCode) span.setAttribute(GATEWAY_ATTRIBUTES.failureCode, result.failureCode);
      if (result.status !== undefined) {
        span.setAttribute(GATEWAY_ATTRIBUTES.statusCode, result.status);
      }
      if (result.bytes !== undefined) {
        recorded.executorResponseSize.record(result.bytes, outcome);
        span.setAttribute(GATEWAY_ATTRIBUTES.responseSize, result.bytes);
      }
      if (result.outcome !== "success") span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    },
  };
}

/**
 * Held on `globalThis`: Next.js bundles `instrumentation.ts` separately from
 * the route handlers, so a module-level variable set at registration would
 * never be seen by the routes' copy of this module.
 */
const FLUSH_KEY = Symbol.for("hypequery.telemetry.flush");
type FlushHolder = { [FLUSH_KEY]?: () => void };

/**
 * Set by the SDK at registration. On Vercel a function can be frozen once its
 * response is sent, before a batch exports, so each invocation schedules a
 * flush for after the response.
 */
export function setTelemetryFlush(scheduler: (() => void) | undefined) {
  (globalThis as FlushHolder)[FLUSH_KEY] = scheduler;
}

function scheduleTelemetryFlush() {
  try {
    (globalThis as FlushHolder)[FLUSH_KEY]?.();
  } catch {
    // Outside a request scope there is nothing to defer to; the batch
    // processor's own timer still exports.
  }
}
