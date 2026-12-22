import { metrics } from "@opentelemetry/api";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import {
  defaultResource,
  detectResources,
  envDetector,
  resourceFromAttributes,
} from "@opentelemetry/resources";
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { registerTracerProvider, samplerFromEnvironment } from "./tracing";
import { after } from "next/server";
import { setTelemetryFlush } from "./gateway";
import { RedactingSpanProcessor } from "./redaction";

/**
 * Which signals export, decided from the standard OpenTelemetry variables.
 *
 * Opt-in: nothing exports unless an OTLP endpoint is configured, so tests and
 * local development need no collector. `OTEL_SDK_DISABLED=true` or an exporter
 * of `none` turns a signal off even with an endpoint.
 */
export function telemetrySignals(environment: NodeJS.ProcessEnv) {
  if (environment.OTEL_SDK_DISABLED?.trim().toLowerCase() === "true") {
    return { traces: false, metrics: false };
  }
  const shared = Boolean(environment.OTEL_EXPORTER_OTLP_ENDPOINT?.trim());
  const exporterOn = (name: string | undefined) =>
    !(name ?? "otlp")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .includes("none");
  return {
    traces:
      (shared || Boolean(environment.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim())) &&
      exporterOn(environment.OTEL_TRACES_EXPORTER),
    metrics:
      (shared || Boolean(environment.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT?.trim())) &&
      exporterOn(environment.OTEL_METRICS_EXPORTER),
  };
}

function exportIntervalMs(environment: NodeJS.ProcessEnv) {
  const parsed = Number(environment.OTEL_METRIC_EXPORT_INTERVAL ?? "60000");
  return Number.isSafeInteger(parsed) && parsed >= 1_000 ? parsed : 60_000;
}

/**
 * Registers the exporting SDK for the web runtime (Node.js only).
 *
 * The standard Node SDK rather than `@vercel/otel`, so the gateway's metrics
 * export over the same OTLP endpoint as its traces. Next.js emits its own
 * request spans once a provider is registered, and the gateway span nests
 * under them. No auto-instrumentation is added, so nothing records request
 * bodies, SQL or credentials by default, and `RedactingSpanProcessor` strips
 * hosts and query strings from Next.js's own spans. The exporters read headers and
 * timeouts from `OTEL_EXPORTER_OTLP_*`, and the sampler from
 * `OTEL_TRACES_SAMPLER`.
 */
export function registerWebTelemetry(environment: NodeJS.ProcessEnv) {
  const signals = telemetrySignals(environment);
  if (!signals.traces && !signals.metrics) return signals;

  const resource = defaultResource()
    .merge(
      resourceFromAttributes({
        "service.name": "hypequery-cloud-web",
        ...(environment.VERCEL_GIT_COMMIT_SHA
          ? { "service.version": environment.VERCEL_GIT_COMMIT_SHA }
          : {}),
        ...(environment.VERCEL_ENV
          ? { "deployment.environment.name": environment.VERCEL_ENV }
          : {}),
        ...(environment.VERCEL_REGION ? { "cloud.region": environment.VERCEL_REGION } : {}),
      }),
    )
    .merge(detectResources({ detectors: [envDetector] }));

  let tracerProvider: TracerProvider | undefined;
  if (signals.traces) {
    tracerProvider = new TracerProvider({
      resource,
      sampler: samplerFromEnvironment(environment),
      spanProcessors: [
        new RedactingSpanProcessor(),
        new BatchSpanProcessor({ exporter: new OTLPTraceExporter() }),
      ],
    });
    registerTracerProvider(tracerProvider);
  }

  let meterProvider: MeterProvider | undefined;
  if (signals.metrics) {
    meterProvider = new MeterProvider({
      resource,
      readers: [
        new PeriodicExportingMetricReader({
          exporter: new OTLPMetricExporter(),
          exportIntervalMillis: exportIntervalMs(environment),
        }),
      ],
    });
    metrics.setGlobalMeterProvider(meterProvider);
  }

  // `after` runs once the response is sent and keeps the function alive until
  // the flush settles, so a frozen instance does not strand a batch. Spans
  // flush per invocation, as Vercel's own integration does; cumulative
  // metrics at most once per export interval, so traffic does not multiply
  // collector requests.
  const interval = exportIntervalMs(environment);
  let lastMetricFlush = Date.now();
  setTelemetryFlush(() => {
    const flushMetrics = meterProvider !== undefined && Date.now() - lastMetricFlush >= interval;
    if (flushMetrics) lastMetricFlush = Date.now();
    after(async () => {
      await Promise.allSettled([
        tracerProvider?.forceFlush(),
        flushMetrics ? meterProvider?.forceFlush() : undefined,
      ]);
    });
  });
  return signals;
}
