import { createHash } from "node:crypto";
import { context, metrics, propagation, trace } from "@opentelemetry/api";
import type { DatabaseAdapter, QueryExecutionOptions } from "@hypequery/clickhouse";
import {
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentContract,
} from "@hypequery/protocol";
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
import { registerTracerProvider } from "./telemetry-tracing.js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createAdmissionController } from "./admission.js";
import { createSemanticExecutionHandler } from "./execution.js";
import { createExecutorService } from "./service.js";
import type { SqlClient } from "./state.js";
import { observeAdmission } from "./telemetry.js";
import { telemetrySignals } from "./telemetry-sdk.js";

const TOKEN = "t".repeat(48);
const REVISION = "a".repeat(64);
const REQUEST_ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
const TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736";
const PARENT_SPAN_ID = "00f067aa0ba902b7";
const TRACEPARENT = `00-${TRACE_ID}-${PARENT_SPAN_ID}-01`;
const PASSWORD = "decrypted-password-value";
const FILTER_VALUE = "filter-value-that-must-not-leak";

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
});

afterEach(() => {
  spans.reset();
});

afterAll(async () => {
  await tracerProvider.shutdown();
  await meterProvider.shutdown();
  trace.disable();
  context.disable();
  propagation.disable();
  metrics.disable();
});

function contract() {
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: "analytics.orders",
        tenant: { kind: "not-required" },
        dimensions: [
          {
            name: "status",
            type: "string",
            source: { kind: "column", column: "status" },
            filterable: true,
            groupable: true,
          },
        ],
        measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
        filters: [{ name: "status", field: "status", operators: ["eq"] }],
        relationships: [],
        endpoint: {
          access: { kind: "public" },
          tenant: { kind: "not-required" },
          path: "/api/analytics/datasets/orders/query",
        },
      },
    ],
  };
}

function fakeSql(): SqlClient {
  const prepared = prepareProtocolDeploymentContract(contract());
  const manifest = prepareProtocolDeploymentBundleManifest({
    kind: "hypequery-deployment-bundle",
    version: 1,
    deployment: {
      path: "deployment.json",
      sha256: createHash("sha256").update(prepared.bytes).digest("hex"),
      byteLength: prepared.bytes.byteLength,
      identity: prepared.identity,
    },
    artifacts: [],
  });
  return {
    async query<T>(text: string) {
      if (text.includes("clickhouse_connection")) {
        return {
          rows: [
            {
              host: "https://clickhouse.example.com",
              database: "analytics",
              username: "reader",
              secret_id: "clickhouse-credentials:project-1",
              encryption_context: "clickhouse-credentials:org-1:project-1",
              secret_updated_at: "2026-09-15T00:00:00.000Z",
              key_version: null,
              key_provider: "aws-kms",
              key_reference: "arn:aws:kms:eu-central-1:1:key/abc",
              encrypted_data_key: "ZGF0YS1rZXk=",
              iv: "aXZpdml2aXZpdg==",
              ciphertext: "Y2lwaGVy",
              auth_tag: "dGFn",
            },
          ] as T[],
        };
      }
      return {
        rows: [
          {
            project_id: "project-1",
            organization_id: "org-1",
            protocol_name: "acme:analytics",
            activation_revision: REVISION,
            release_identity: "d".repeat(64),
            bundle_identity: manifest.identity,
            manifest: manifest.manifest,
            contract: prepared.contract,
          },
        ] as T[],
      };
    },
  };
}

/** Stands in for ClickHouse behind the real query builder, planner and data plane. */
function fakeAdapter() {
  const sent: Array<{ sql: string; params: unknown[] | undefined; queryId?: string }> = [];
  const adapter: DatabaseAdapter = {
    name: "clickhouse",
    async query<T>(sql: string, params?: unknown[], options?: QueryExecutionOptions) {
      sent.push({ sql, params, ...(options?.queryId ? { queryId: options.queryId } : {}) });
      return [{ status: "secret-row-value", revenue: "42" }] as T[];
    },
    async close() {},
  };
  return { adapter, sent };
}

function service(overrides: { admission?: ReturnType<typeof createAdmissionController> } = {}) {
  const { adapter, sent } = fakeAdapter();
  const handle = createSemanticExecutionHandler({
    sql: fakeSql(),
    decryptor: { decrypt: vi.fn(async () => JSON.stringify({ password: PASSWORD })) },
    probeReadonlyLevel: vi.fn(async () => 0 as const),
    allowPrivateClickHouse: true,
    createClickHouseAdapter: () => adapter as never,
    ...(overrides.admission ? { admission: overrides.admission } : {}),
  });
  const executor = createExecutorService({
    token: TOKEN,
    handle,
    operationalLogger: () => undefined,
  });
  return { executor, sent, close: () => handle.close() };
}

function invocation(operation: Record<string, unknown> = {}) {
  return new Request("http://executor.internal/v1/semantic-invocations", {
    method: "POST",
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/json",
      traceparent: TRACEPARENT,
    },
    body: JSON.stringify({
      kind: "hypequery-cloud-semantic-execution",
      version: 2,
      requestId: REQUEST_ID,
      target: { projectId: "project-1" },
      activationRevision: REVISION,
      principal: { subject: "credential-id", roles: [], scopes: [] },
      operation: {
        kind: "dataset",
        dataset: "orders",
        dimensions: ["status"],
        measures: ["revenue"],
        filters: [
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "status" },
            right: { kind: "literal", value: FILTER_VALUE },
          },
        ],
        ...operation,
      },
    }),
  });
}

function named(name: string): ReadableSpan {
  const found = spans.getFinishedSpans().find((span) => span.name === name);
  if (!found) {
    throw new Error(
      `No ${name} span; got ${spans
        .getFinishedSpans()
        .map((span) => span.name)
        .join(", ")}`,
    );
  }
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

describe("executor telemetry", () => {
  it("continues the gateway's trace and tags every ClickHouse query with the request id", async () => {
    const { executor, sent, close } = service();

    const response = await executor.handle(invocation());
    await close();

    expect(await response.clone().json()).toMatchObject({ ok: true });
    expect(response.status).toBe(200);
    const root = named("executor.invocation");
    expect(root.spanContext().traceId).toBe(TRACE_ID);
    expect(root.parentSpanContext?.spanId).toBe(PARENT_SPAN_ID);
    expect(root.attributes).toMatchObject({
      "hypequery.request_id": REQUEST_ID,
      "hypequery.dataset": "orders",
      "hypequery.outcome": "success",
      "http.response.status_code": 200,
    });

    // Admission, planning and execution nest under the invocation.
    for (const name of [
      "executor.resolve_target",
      "executor.admission",
      "executor.connection",
      "executor.semantic_query",
      "clickhouse.query",
    ]) {
      expect(named(name).spanContext().traceId).toBe(TRACE_ID);
    }
    expect(named("executor.admission").parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    expect(named("clickhouse.query").parentSpanContext?.spanId).toBe(
      named("executor.semantic_query").spanContext().spanId,
    );

    // The id reaches ClickHouse, so system.query_log joins to the request log.
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.map((query) => query.queryId)).toEqual(
      sent.map((_, index) => `${REQUEST_ID}:${index + 1}`),
    );
    expect(named("clickhouse.query").attributes).toMatchObject({
      "db.system.name": "clickhouse",
      "db.clickhouse.query_id": `${REQUEST_ID}:1`,
      "hypequery.outcome": "success",
    });
  });

  it("records no SQL, parameter values, credentials or result rows", async () => {
    const { executor, sent, close } = service();

    await executor.handle(invocation());
    await close();

    const exported = JSON.stringify(
      spans.getFinishedSpans().map((span) => ({
        name: span.name,
        attributes: span.attributes,
        events: span.events,
        status: span.status,
      })),
    );
    // The values did reach ClickHouse, so their absence below is meaningful.
    expect(sent[0]?.sql).toContain("analytics.orders");
    expect(JSON.stringify(sent)).toContain(FILTER_VALUE);
    for (const secret of [
      PASSWORD,
      TOKEN,
      FILTER_VALUE,
      "secret-row-value",
      "SELECT",
      "analytics.orders",
      "clickhouse.example.com",
    ]) {
      expect(exported).not.toContain(secret);
    }
    const metricText = JSON.stringify(await collected());
    for (const secret of [PASSWORD, FILTER_VALUE, REQUEST_ID, "secret-row-value"]) {
      expect(metricText).not.toContain(secret);
    }
  });

  it("exports invocation, ClickHouse and response-size metrics by outcome", async () => {
    const { executor, close } = service();
    await executor.handle(invocation());
    await close();

    const all = await collected();
    expect(points(all, "hypequery.executor.invocation.duration")).toContainEqual(
      expect.objectContaining({ attributes: { "hypequery.outcome": "success" } }),
    );
    expect(points(all, "hypequery.clickhouse.query.duration")).toContainEqual(
      expect.objectContaining({ attributes: { "hypequery.outcome": "success" } }),
    );
    expect(points(all, "hypequery.executor.response.size")).toContainEqual(
      expect.objectContaining({ attributes: { "hypequery.outcome": "success" } }),
    );
    expect(points(all, "hypequery.executor.admission.wait")).toContainEqual(
      expect.objectContaining({ attributes: { "hypequery.outcome": "admitted" } }),
    );
  });

  it("counts admission refusals by reason and reports queue usage", async () => {
    const admission = createAdmissionController({
      maxConcurrent: 1,
      maxConcurrentPerOrganization: 1,
      maxConcurrentPerProject: 1,
      maxQueued: 0,
      maxQueuedPerOrganization: 0,
      maxQueueWaitMs: 0,
    });
    const held = await admission.acquire({ organizationId: "org-1", projectId: "project-1" });
    observeAdmission(() => admission.snapshot());
    const { executor, close } = service({ admission });

    const response = await executor.handle(invocation());
    if (held.admitted) held.release();
    await close();

    expect(response.status).toBe(503);
    expect(named("executor.admission").attributes).toMatchObject({
      "hypequery.outcome": "queue-full",
      "hypequery.organization_id": "org-1",
    });
    expect(named("executor.invocation").attributes).toMatchObject({
      "hypequery.outcome": "executor-unavailable",
      "hypequery.failure_code": "HQ_EXEC_SATURATED",
    });
    const all = await collected();
    expect(points(all, "hypequery.executor.admission.refusals")).toContainEqual(
      expect.objectContaining({ attributes: { "hypequery.admission.reason": "queue-full" } }),
    );
    expect(points(all, "hypequery.executor.admission.in_flight")).toHaveLength(1);
    expect(points(all, "hypequery.executor.admission.queued")).toHaveLength(1);
  });

  it("starts a new trace when the gateway sent no valid traceparent", async () => {
    const { executor, close } = service();
    const request = invocation();
    request.headers.set("traceparent", "garbage");

    await executor.handle(request);
    await close();

    const root = named("executor.invocation");
    expect(root.spanContext().traceId).not.toBe(TRACE_ID);
    expect(root.parentSpanContext).toBeUndefined();
  });
});

describe("telemetry configuration", () => {
  it("exports nothing unless an OTLP endpoint is configured", () => {
    expect(telemetrySignals({})).toEqual({ traces: false, metrics: false });
    expect(telemetrySignals({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318" })).toEqual({
      traces: true,
      metrics: true,
    });
    expect(
      telemetrySignals({ OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://collector:4318/v1/traces" }),
    ).toEqual({ traces: true, metrics: false });
    expect(
      telemetrySignals({
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
        OTEL_METRICS_EXPORTER: "none",
      }),
    ).toEqual({ traces: true, metrics: false });
    expect(
      telemetrySignals({
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
        OTEL_SDK_DISABLED: "true",
      }),
    ).toEqual({ traces: false, metrics: false });
  });
});
