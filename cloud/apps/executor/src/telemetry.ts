import {
  ROOT_CONTEXT,
  SpanStatusCode,
  metrics,
  trace,
  type Attributes,
  type Context,
  type Counter,
  type Histogram,
  type MeterProvider,
  type Span,
} from "@opentelemetry/api";
import { formatCloudTraceparent, parseCloudTraceparent } from "@hypequery-app/execution-contract";
import type { AdmissionSnapshot } from "./admission.js";

/**
 * The executor's spans and metrics.
 *
 * Written against the OpenTelemetry API only. With no SDK registered (tests,
 * local development, or no `OTEL_EXPORTER_OTLP_ENDPOINT`), every call here is a
 * no-op. `telemetry-sdk.ts` registers the exporting SDK at startup.
 *
 * Attributes are an allow-list of operational identifiers: request, trace and
 * the app's row ids, dataset names, outcome categories, durations and sizes. Never
 * SQL, parameter values, semantic arguments, credentials, hostnames or result
 * rows (production-deployment-pipeline.md, "Observability").
 */
export const EXECUTOR_INSTRUMENTATION_SCOPE = "@hypequery-app/executor";

export const TELEMETRY_ATTRIBUTES = Object.freeze({
  requestId: "hypequery.request_id",
  dataset: "hypequery.dataset",
  activationRevision: "hypequery.activation_revision",
  organizationId: "hypequery.organization_id",
  projectId: "hypequery.project_id",
  outcome: "hypequery.outcome",
  failureCode: "hypequery.failure_code",
  admissionReason: "hypequery.admission.reason",
  admissionWaitMs: "hypequery.admission.wait_ms",
  queryId: "db.clickhouse.query_id",
  dbSystem: "db.system.name",
  statusCode: "http.response.status_code",
  responseSize: "http.response.body.size",
  rows: "hypequery.result.rows",
  /** Set on a ClickHouse query sent again because nothing came back the first time. */
  retry: "hypequery.clickhouse.retry",
});

export function executorTracer() {
  return trace.getTracer(EXECUTOR_INSTRUMENTATION_SCOPE);
}

/**
 * The context an incoming `traceparent` names, so the executor's spans join the
 * gateway's trace. Malformed or absent headers start a new trace.
 */
export function contextFromTraceparent(value: string | null | undefined): Context {
  const parent = parseCloudTraceparent(value);
  if (!parent) return ROOT_CONTEXT;
  return trace.setSpanContext(ROOT_CONTEXT, {
    traceId: parent.traceId,
    spanId: parent.spanId,
    traceFlags: Number.parseInt(parent.traceFlags, 16),
    isRemote: true,
  });
}

/** The trace id to log for a span: its own when tracing runs, the caller's otherwise. */
export function traceIdOf(span: Span, fallback: string | null): string | null {
  const { traceId, spanId, traceFlags } = span.spanContext();
  return formatCloudTraceparent(traceId, spanId, traceFlags)?.traceId ?? fallback;
}

/** Runs `fn` in a child span of the active one, ending it however `fn` settles. */
export async function inSpan<T>(
  name: string,
  attributes: Attributes,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  return executorTracer().startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (error) {
      // The class name only: provider messages can carry SQL or hostnames.
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.setAttribute("error.type", error instanceof Error ? error.name : "unknown");
      throw error;
    } finally {
      span.end();
    }
  });
}

export interface ExecutorInstruments {
  readonly invocationDuration: Histogram;
  readonly admissionRefusals: Counter;
  readonly admissionWait: Histogram;
  readonly clickHouseQueryDuration: Histogram;
  readonly responseSize: Histogram;
  readonly resultRows: Histogram;
}

/**
 * Histogram buckets in seconds, from a cache-warm query to the longest
 * deadline: 30 s by default, up to 300 s for a connection that raises it.
 */
const DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30, 60, 120, 300,
];
const SIZE_BUCKETS = [256, 1_024, 4_096, 16_384, 65_536, 262_144, 1_048_576, 4_194_304, 8_388_608];
const ROW_BUCKETS = [0, 1, 10, 100, 1_000, 10_000, 100_000];

let cached:
  { readonly provider: MeterProvider; readonly instruments: ExecutorInstruments } | undefined;

/**
 * Instruments from the current global meter provider.
 *
 * Resolved per call rather than at import: the metrics API has no proxy, so a
 * meter taken before the SDK registers would stay a no-op for good.
 */
export function executorInstruments(): ExecutorInstruments {
  const provider = metrics.getMeterProvider();
  if (cached?.provider === provider) return cached.instruments;
  const meter = provider.getMeter(EXECUTOR_INSTRUMENTATION_SCOPE);
  const instruments: ExecutorInstruments = Object.freeze({
    invocationDuration: meter.createHistogram("hypequery.executor.invocation.duration", {
      description: "Semantic invocations handled by the executor, by outcome.",
      unit: "s",
      advice: { explicitBucketBoundaries: DURATION_BUCKETS },
    }),
    admissionRefusals: meter.createCounter("hypequery.executor.admission.refusals", {
      description: "Invocations refused for capacity before execution, by reason.",
    }),
    admissionWait: meter.createHistogram("hypequery.executor.admission.wait", {
      description: "Time spent waiting for an admission slot, admitted or not.",
      unit: "s",
      advice: { explicitBucketBoundaries: DURATION_BUCKETS },
    }),
    clickHouseQueryDuration: meter.createHistogram("hypequery.clickhouse.query.duration", {
      description: "ClickHouse queries issued for semantic invocations, by outcome.",
      unit: "s",
      advice: { explicitBucketBoundaries: DURATION_BUCKETS },
    }),
    responseSize: meter.createHistogram("hypequery.executor.response.size", {
      description: "Bytes the executor returned to the gateway, by outcome.",
      unit: "By",
      advice: { explicitBucketBoundaries: SIZE_BUCKETS },
    }),
    resultRows: meter.createHistogram("hypequery.executor.result.rows", {
      description: "Rows returned by successful invocations.",
      unit: "{row}",
      advice: { explicitBucketBoundaries: ROW_BUCKETS },
    }),
  });
  cached = { provider, instruments };
  return instruments;
}

/**
 * Reports admission usage as gauges, read from the controller when exported.
 * Called once at startup with the process's controller.
 */
export function observeAdmission(snapshot: () => AdmissionSnapshot) {
  const meter = metrics.getMeterProvider().getMeter(EXECUTOR_INSTRUMENTATION_SCOPE);
  const inFlight = meter.createObservableGauge("hypequery.executor.admission.in_flight", {
    description: "Executions holding an admission slot on this instance.",
  });
  const queued = meter.createObservableGauge("hypequery.executor.admission.queued", {
    description: "Invocations waiting for an admission slot on this instance.",
  });
  meter.addBatchObservableCallback(
    (result) => {
      const current = snapshot();
      result.observe(inFlight, current.inFlight);
      result.observe(queued, current.queued);
    },
    [inFlight, queued],
  );
}
