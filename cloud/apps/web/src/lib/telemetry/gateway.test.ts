import { validateCloudSemanticExecutionRequest } from "@hypequery-app/execution-contract";
import { context, metrics, propagation, trace } from "@opentelemetry/api";
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
  type ResourceMetrics,
} from "@opentelemetry/sdk-metrics";
import {
  InMemorySpanExporter,
  TracerProvider,
  SimpleSpanProcessor,
  type ReadableSpan,
} from "@opentelemetry/sdk-trace";
import { registerTracerProvider } from "./tracing";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ recordGatewayRequest: vi.fn(), recordBillableUsage: vi.fn() }));
vi.mock("@/lib/request-logs/store", () => ({ recordGatewayRequest: mocks.recordGatewayRequest }));
vi.mock("@/lib/usage-metering/recorder", () => ({
  recordBillableUsage: mocks.recordBillableUsage,
}));

import { invokeExecutionService } from "@/lib/execution/executor-client";
import type { ExecutionPool } from "@/lib/execution/executor-destination";
import { createGatewayInvocationRecord } from "@/lib/request-logs/gateway-recorder";
import { startGatewayTrace } from "./gateway";
import { telemetrySignals } from "./sdk";

const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const CALLER_SPAN_ID = "00f067aa0ba902b7";
const INCOMING = `00-${TRACE_ID}-${CALLER_SPAN_ID}-01`;
const REQUEST_ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
const FILTER_VALUE = "filter-value-that-must-not-leak";
const ROW_VALUE = "row-value-that-must-not-leak";

const pool: ExecutionPool = Object.freeze({
  name: "default",
  url: new URL("https://executor.internal"),
  token: "executor-token-that-is-long-enough-to-pass",
});

const invocation = validateCloudSemanticExecutionRequest({
  kind: "hypequery-cloud-semantic-execution",
  version: 2,
  requestId: REQUEST_ID,
  target: { projectId: "project-id" },
  activationRevision: "a".repeat(64),
  principal: { subject: "credential-id", roles: ["analyst"], scopes: ["orders:read"] },
  tenantId: "tenant-42",
  operation: {
    kind: "dataset",
    dataset: "orders",
    measures: ["revenue"],
    filters: [
      {
        kind: "comparison",
        operator: "eq",
        left: { kind: "reference", name: "status" },
        right: { kind: "literal", value: FILTER_VALUE },
      },
    ],
  },
});

function success() {
  return new Response(
    JSON.stringify({
      ok: true,
      result: {
        kind: "hypequery-semantic-invocation-result",
        version: 1,
        activationRevision: "a".repeat(64),
        data: [{ status: ROW_VALUE, revenue: 100 }],
        meta: { rowCount: 1 },
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

const spans = new InMemorySpanExporter();
const metricExporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
const reader = new PeriodicExportingMetricReader({
  exporter: metricExporter,
  exportIntervalMillis: 60_000,
});
const tracerProvider = new TracerProvider({
  spanProcessors: [new SimpleSpanProcessor({ exporter: spans })],
});
const meterProvider = new MeterProvider({ readers: [reader] });

beforeAll(() => {
  registerTracerProvider(tracerProvider);
  metrics.setGlobalMeterProvider(meterProvider);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

afterEach(() => {
  spans.reset();
  vi.clearAllMocks();
});

afterAll(async () => {
  await tracerProvider.shutdown();
  await meterProvider.shutdown();
  trace.disable();
  context.disable();
  propagation.disable();
  metrics.disable();
  vi.restoreAllMocks();
});

function named(name: string): ReadableSpan {
  const found = spans.getFinishedSpans().find((span) => span.name === name);
  if (!found) throw new Error(`No ${name} span`);
  return found;
}

async function collected(): Promise<ResourceMetrics[]> {
  metricExporter.reset();
  await reader.forceFlush();
  return metricExporter.getMetrics();
}

function points(all: ResourceMetrics[], name: string) {
  return all
    .flatMap((resource) => resource.scopeMetrics)
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === name)
    .flatMap((metric) => metric.dataPoints as Array<{ attributes: Record<string, unknown> }>);
}

/** One REST invocation as the execute handler runs it: trace, record, executor call. */
async function invoke(doFetch: ReturnType<typeof vi.fn>, incoming: string | null = INCOMING) {
  const gateway = startGatewayTrace({
    transport: "rest",
    requestId: REQUEST_ID,
    projectId: "project-id",
    draft: false,
    incomingTraceparent: incoming,
  });
  const result = await gateway.run(
    async () => {
      const record = createGatewayInvocationRecord({
        requestId: REQUEST_ID,
        traceId: gateway.traceId,
        projectId: "project-id",
        transport: "rest",
        operation: "dataset-query",
        method: "POST",
        path: "/api/analytics/orders/query",
        cacheStatus: "not-applicable",
        actorKind: "credential",
        actorId: "credential-id",
      });
      const executed = await invokeExecutionService(
        { request: invocation, traceparent: gateway.traceparent },
        { pool, fetch: doFetch as never },
      );
      const response = Response.json(executed, { status: executed.ok ? 200 : 503 });
      await record.finish(response, {
        outcomeCategory: executed.ok ? "success" : executed.failure.category,
        datasetName: "orders",
      });
      return response;
    },
    (response) => response.status,
  );
  return { gateway, result };
}

describe("gateway telemetry", () => {
  it("continues the caller's trace and forwards the executor call's span", async () => {
    const doFetch = vi.fn(async () => success());

    const { gateway } = await invoke(doFetch);

    const root = named("hypequery.gateway.invocation");
    const call = named("hypequery.executor.call");
    expect(root.spanContext().traceId).toBe(TRACE_ID);
    expect(root.parentSpanContext?.spanId).toBe(CALLER_SPAN_ID);
    expect(gateway.traceId).toBe(TRACE_ID);
    expect(gateway.traceparent).toBe(`00-${TRACE_ID}-${root.spanContext().spanId}-01`);
    expect(call.parentSpanContext?.spanId).toBe(root.spanContext().spanId);

    // The executor continues from the client span, so its spans nest under it.
    const [, init] = doFetch.mock.calls[0]! as unknown as [URL, RequestInit];
    expect(new Headers(init.headers).get("traceparent")).toBe(
      `00-${TRACE_ID}-${call.spanContext().spanId}-01`,
    );
    // The request id still travels in the envelope and is on both spans.
    expect(JSON.parse(init.body as string).requestId).toBe(REQUEST_ID);
    expect(root.attributes).toMatchObject({
      "hypequery.request_id": REQUEST_ID,
      "hypequery.transport": "rest",
      "hypequery.outcome": "success",
      "hypequery.dataset": "orders",
      "http.response.status_code": 200,
    });
    expect(call.attributes).toMatchObject({
      "hypequery.request_id": REQUEST_ID,
      "hypequery.outcome": "success",
      "http.response.status_code": 200,
    });
  });

  it("starts its own trace without a caller traceparent", async () => {
    const { gateway } = await invoke(
      vi.fn(async () => success()),
      null,
    );

    const root = named("hypequery.gateway.invocation");
    expect(root.parentSpanContext).toBeUndefined();
    expect(gateway.traceId).toBe(root.spanContext().traceId);
    expect(gateway.traceId).not.toBe(TRACE_ID);
  });

  it("records no credentials, arguments, tenant values or result rows", async () => {
    await invoke(vi.fn(async () => success()));

    const exported = JSON.stringify(
      spans.getFinishedSpans().map((span) => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events,
        status: span.status,
      })),
    );
    for (const secret of [pool.token, FILTER_VALUE, ROW_VALUE, "tenant-42", "executor.internal"]) {
      expect(exported).not.toContain(secret);
    }
    const metricText = JSON.stringify(await collected());
    for (const secret of [pool.token, FILTER_VALUE, ROW_VALUE, REQUEST_ID, "tenant-42"]) {
      expect(metricText).not.toContain(secret);
    }
  });

  it("exports request and executor-call metrics by route and outcome", async () => {
    await invoke(vi.fn(async () => success()));
    await invoke(vi.fn(async () => new Response("bad gateway", { status: 502 })));

    const all = await collected();
    const requests = points(all, "hypequery.gateway.request.duration");
    expect(requests).toContainEqual(
      expect.objectContaining({
        attributes: {
          "hypequery.transport": "rest",
          "hypequery.draft": false,
          "hypequery.outcome": "success",
          "http.response.status_code": 200,
        },
      }),
    );
    expect(requests).toContainEqual(
      expect.objectContaining({
        attributes: expect.objectContaining({ "hypequery.outcome": "executor-unavailable" }),
      }),
    );
    expect(points(all, "hypequery.gateway.executor.duration")).toContainEqual(
      expect.objectContaining({ attributes: { "hypequery.outcome": "success" } }),
    );
    expect(points(all, "hypequery.gateway.executor.response.size")).toContainEqual(
      expect.objectContaining({ attributes: { "hypequery.outcome": "success" } }),
    );
  });
});

describe("telemetry configuration", () => {
  it("exports nothing unless an OTLP endpoint is configured", () => {
    expect(telemetrySignals({} as NodeJS.ProcessEnv)).toEqual({ traces: false, metrics: false });
    expect(
      telemetrySignals({ OTEL_EXPORTER_OTLP_ENDPOINT: "https://otlp.example" } as never),
    ).toEqual({ traces: true, metrics: true });
    expect(
      telemetrySignals({
        OTEL_EXPORTER_OTLP_ENDPOINT: "https://otlp.example",
        OTEL_TRACES_EXPORTER: "none",
      } as never),
    ).toEqual({ traces: false, metrics: true });
    expect(
      telemetrySignals({
        OTEL_EXPORTER_OTLP_ENDPOINT: "https://otlp.example",
        OTEL_SDK_DISABLED: "true",
      } as never),
    ).toEqual({ traces: false, metrics: false });
  });
});

describe("telemetry flush", () => {
  it("reaches the routes' copy of the module from the one instrumentation registered", async () => {
    // Next.js bundles instrumentation separately from route handlers, so each
    // gets its own instance of this module.
    vi.resetModules();
    const registered = await import("./gateway");
    vi.resetModules();
    const routes = await import("./gateway");
    expect(routes).not.toBe(registered);

    const scheduler = vi.fn();
    registered.setTelemetryFlush(scheduler);
    try {
      await routes
        .startGatewayTrace({
          transport: "rest",
          requestId: "request-flush",
          projectId: "project-1",
          draft: false,
        })
        .run(async () => undefined);
      expect(scheduler).toHaveBeenCalledOnce();
    } finally {
      registered.setTelemetryFlush(undefined);
    }
  });
});
