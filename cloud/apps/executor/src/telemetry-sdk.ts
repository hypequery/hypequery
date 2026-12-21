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
import { registerTracerProvider, samplerFromEnvironment } from "./telemetry-tracing.js";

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

export interface TelemetryRuntime {
  readonly traces: boolean;
  readonly metrics: boolean;
  /** Flushes and stops exporting. Bounded by the exporters' own timeouts. */
  shutdown(): Promise<void>;
}

/**
 * Registers the exporting SDK for the executor process.
 *
 * No auto-instrumentation: the spans are the ones `telemetry.ts` defines, so
 * nothing records SQL, request bodies or connection strings by default. The
 * exporters read the rest of their configuration (headers, protocol details,
 * timeouts) from the standard `OTEL_EXPORTER_OTLP_*` variables, and the
 * sampler from `OTEL_TRACES_SAMPLER`.
 */
export function startExecutorTelemetry(environment: NodeJS.ProcessEnv): TelemetryRuntime {
  const signals = telemetrySignals(environment);
  if (!signals.traces && !signals.metrics) {
    return { ...signals, shutdown: async () => undefined };
  }

  const resource = defaultResource()
    .merge(resourceFromAttributes({ "service.name": "hypequery-cloud-executor" }))
    .merge(detectResources({ detectors: [envDetector] }));

  let tracerProvider: TracerProvider | undefined;
  if (signals.traces) {
    tracerProvider = new TracerProvider({
      resource,
      sampler: samplerFromEnvironment(environment),
      spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })],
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

  return {
    ...signals,
    async shutdown() {
      await Promise.allSettled([tracerProvider?.shutdown(), meterProvider?.shutdown()]);
    },
  };
}
