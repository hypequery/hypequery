import { afterEach, describe, expect, it } from "vitest";
import { context, propagation, trace } from "@opentelemetry/api";
import { TracerProvider } from "@opentelemetry/sdk-trace";
import { registerTracerProvider, samplerFromEnvironment } from "./telemetry-tracing.js";

const sampler = (OTEL_TRACES_SAMPLER?: string, OTEL_TRACES_SAMPLER_ARG?: string) =>
  samplerFromEnvironment({
    NODE_ENV: "test",
    OTEL_TRACES_SAMPLER,
    OTEL_TRACES_SAMPLER_ARG,
  }).toString();

afterEach(() => {
  trace.disable();
  context.disable();
  propagation.disable();
});

describe("tracing setup", () => {
  it("reads the standard sampler variables, defaulting to parentbased_always_on", () => {
    expect(sampler()).toMatch(/^ParentBased\{root=AlwaysOnSampler/);
    expect(sampler("nonsense")).toMatch(/^ParentBased\{root=AlwaysOnSampler/);
    expect(sampler("always_off")).toBe("AlwaysOffSampler");
    expect(sampler("traceidratio", "0.25")).toBe("TraceIdRatioBased{0.25}");
    expect(sampler("traceidratio", "2")).toBe("TraceIdRatioBased{1}");
    expect(sampler("parentbased_traceidratio", "0.5")).toMatch(
      /^ParentBased\{root=TraceIdRatioBased\{0.5\}/,
    );
  });

  it("registers context and W3C propagation, as NodeTracerProvider.register() did", () => {
    registerTracerProvider(new TracerProvider());
    const carrier: Record<string, string> = {};
    trace.getTracer("test").startActiveSpan("parent", (span) => {
      expect(trace.getActiveSpan()).toBe(span);
      propagation.inject(context.active(), carrier);
      span.end();
    });
    expect(carrier.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  });
});
