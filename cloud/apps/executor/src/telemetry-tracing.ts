import { context, propagation, trace, type TracerProvider } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  CompositePropagator,
  W3CBaggagePropagator,
  W3CTraceContextPropagator,
} from "@opentelemetry/core";
import {
  AlwaysOffSampler,
  AlwaysOnSampler,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  type Sampler,
} from "@opentelemetry/sdk-trace";

function samplerRatio(argument: string | undefined) {
  const ratio = Number(argument?.trim() || "1");
  return Number.isFinite(ratio) && ratio >= 0 && ratio <= 1 ? ratio : 1;
}

/**
 * The sampler `OTEL_TRACES_SAMPLER` (and `OTEL_TRACES_SAMPLER_ARG`) names.
 * OpenTelemetry 3 moved environment configuration out of the trace SDK, so
 * this reads the standard values itself; unknown values fall back to the
 * specification's default, `parentbased_always_on`.
 */
export function samplerFromEnvironment(environment: NodeJS.ProcessEnv): Sampler {
  const ratio = () =>
    new TraceIdRatioBasedSampler(samplerRatio(environment.OTEL_TRACES_SAMPLER_ARG));
  switch (environment.OTEL_TRACES_SAMPLER?.trim().toLowerCase()) {
    case "always_on":
      return new AlwaysOnSampler();
    case "always_off":
      return new AlwaysOffSampler();
    case "traceidratio":
      return ratio();
    case "parentbased_always_off":
      return new ParentBasedSampler({ root: new AlwaysOffSampler() });
    case "parentbased_traceidratio":
      return new ParentBasedSampler({ root: ratio() });
    default:
      return new ParentBasedSampler({ root: new AlwaysOnSampler() });
  }
}

/**
 * Makes `provider` the global tracer provider, with the async context manager
 * and the W3C trace-context and baggage propagators: what OpenTelemetry 2's
 * `NodeTracerProvider.register()` did.
 */
export function registerTracerProvider(provider: TracerProvider) {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(
    new CompositePropagator({
      propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator()],
    }),
  );
  trace.setGlobalTracerProvider(provider);
}
