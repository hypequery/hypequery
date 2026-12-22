import { createHash } from "node:crypto";
import { validateCloudSemanticExecutionRequest } from "@hypequery-app/execution-contract";
import {
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentContractAnyVersion,
} from "@hypequery/protocol";
import { describe, expect, it, vi } from "vitest";
import { createSemanticExecutionHandler, invocationVersionFor } from "./execution.js";
import type { SqlClient } from "./state.js";
import type { DatabaseAdapter } from "@hypequery/clickhouse";

/**
 * AN-V3: RFC 0027 funnels and retention, from the envelope through the
 * deployment data plane to Core's portable runtime, with ClickHouse replaced
 * by a query builder that records the statement and returns rows.
 */

const REVISION = "a".repeat(64);
const REQUEST_ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";

const ref = (name: string) => ({ kind: "reference", name });
const eq = (name: string, value: string) => ({
  kind: "comparison",
  operator: "eq",
  left: ref(name),
  right: { kind: "literal", value },
});
const range = (from: string, to: string) => [
  {
    kind: "comparison",
    operator: "gte",
    left: ref("occurredAt"),
    right: { kind: "literal", value: from },
  },
  {
    kind: "comparison",
    operator: "lt",
    left: ref("occurredAt"),
    right: { kind: "literal", value: to },
  },
];

function dimension(name: string, type: string, column: string) {
  return {
    name,
    type,
    source: { kind: "column", column },
    filterable: true,
    groupable: true,
  };
}

/** An event dataset (`activity`) and an ordinary one (`orders`), in contract 2. */
function contract() {
  const endpoint = (path: string) => ({
    access: { kind: "public" },
    tenant: { kind: "not-required" },
    path,
  });
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "activity",
        source: "analytics.activity",
        tenant: { kind: "not-required" },
        timeField: "occurredAt",
        events: { entity: "userId", event: "eventName" },
        dimensions: [
          dimension("userId", "string", "user_id"),
          dimension("eventName", "string", "event_name"),
          dimension("plan", "string", "plan"),
          dimension("occurredAt", "timestamp", "occurred_at"),
        ],
        measures: [{ name: "events", aggregation: "count", field: "user_id", filters: [] }],
        filters: [
          { name: "eventName", field: "eventName", operators: ["eq", "in"] },
          { name: "plan", field: "plan", operators: ["eq"] },
          { name: "occurredAt", field: "occurredAt", operators: ["gte", "lt", "between"] },
        ],
        relationships: [],
        endpoint: endpoint("/activity"),
      },
      {
        name: "orders",
        source: "analytics.orders",
        tenant: { kind: "not-required" },
        dimensions: [dimension("status", "string", "status")],
        measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
        filters: [{ name: "status", field: "status", operators: ["eq"] }],
        relationships: [],
        endpoint: endpoint("/orders"),
      },
    ],
  };
}

function fakeSql(): SqlClient {
  const contractBytes = prepareProtocolDeploymentContractAnyVersion(contract());
  const manifest = prepareProtocolDeploymentBundleManifest({
    kind: "hypequery-deployment-bundle",
    version: 1,
    deployment: {
      path: "deployment.json",
      sha256: createHash("sha256").update(contractBytes.bytes).digest("hex"),
      byteLength: contractBytes.bytes.byteLength,
      identity: contractBytes.identity,
    },
    artifacts: [],
  });
  return {
    async query<T>(text: string): Promise<{ rows: T[] }> {
      if (text.includes("clickhouse_connection"))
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
            contract: contractBytes.contract,
          },
        ] as T[],
      };
    },
  };
}

/**
 * The real query builder and planner, over a ClickHouse adapter that answers
 * every statement with `rows` and records what it was sent.
 */
function deps(rows: readonly Record<string, unknown>[]) {
  const statements: { sql: string; params: unknown[] }[] = [];
  const adapter: DatabaseAdapter = {
    name: "clickhouse",
    async query<T>(sql: string, params?: unknown[]) {
      statements.push({ sql, params: params ?? [] });
      return rows.map((row) => ({ ...row })) as T[];
    },
    async close() {},
  };
  return {
    statements,
    dependencies: {
      sql: fakeSql(),
      decryptor: { decrypt: vi.fn(async () => JSON.stringify({ password: "pw" })) },
      probeReadonlyLevel: vi.fn(async () => 0 as const),
      auditSecretUse: vi.fn(),
      allowPrivateClickHouse: true,
      createClickHouseAdapter: () => adapter as never,
    },
  };
}

function request(operation: unknown, overrides: Record<string, unknown> = {}) {
  return validateCloudSemanticExecutionRequest({
    kind: "hypequery-cloud-semantic-execution",
    version: 2,
    requestId: REQUEST_ID,
    target: { projectId: "project-1" },
    activationRevision: REVISION,
    principal: { subject: "member", roles: [], scopes: [] },
    operation,
    ...overrides,
  });
}

const funnel = {
  kind: "funnel",
  dataset: "activity",
  steps: [
    { name: "signed_up", where: [eq("eventName", "signup")] },
    { name: "first_query", where: [eq("eventName", "query_run")] },
  ],
  window: "7 day",
  filters: range("2026-10-01", "2026-11-01"),
};

const funnelRows = [
  {
    step: "signed_up",
    step_index: 1,
    entities: 120,
    conversion_from_previous: 1,
    conversion_from_first: 1,
    dropoff: 0,
  },
  {
    step: "first_query",
    step_index: 2,
    entities: 48,
    conversion_from_previous: 0.4,
    conversion_from_first: 0.4,
    dropoff: 72,
  },
];

describe("event operations on the executor (AN-V3)", () => {
  const signal = new AbortController().signal;

  it("travels in semantic invocation 1, whatever the expression extension", () => {
    expect(invocationVersionFor(request(funnel).operation)).toBe(1);
  });

  it("runs a funnel through Core's portable runtime and returns its rows", async () => {
    // ClickHouse answers with one row of per-step reach counts; Core shapes the funnel rows.
    const { dependencies, statements } = deps([{ _hq_r1: 120, _hq_r2: 48 }]);
    const handle = createSemanticExecutionHandler(dependencies as never);
    const result = await handle(request(funnel), signal);
    expect(result).toMatchObject({ ok: true, result: { data: funnelRows, meta: { rowCount: 2 } } });
    expect(statements).toHaveLength(1);
    expect(statements[0]!.sql).toContain("windowFunnel");
    // Every caller value is a bound parameter, never inlined.
    expect(statements[0]!.sql).not.toContain("query_run");
    expect(JSON.stringify(statements[0]!.params)).toContain("query_run");
    await handle.close();
  });

  it("runs retention through the same path", async () => {
    const rows = [
      { cohort: "2026-10-05", period: 1, entities: 40, retained: 18, rate: 0.45 },
      { cohort: "2026-10-05", period: 2, entities: 40, retained: 12, rate: 0.3 },
    ];
    // One row per cohort: its size, retained counts per period, and periods fully covered.
    const { dependencies, statements } = deps([
      { _hq_cohort: "2026-10-05", _hq_size: 40, _hq_retained: [18, 12], _hq_observable: 2 },
    ]);
    const handle = createSemanticExecutionHandler(dependencies as never);
    const result = await handle(
      request({
        kind: "retention",
        dataset: "activity",
        start: { where: [eq("eventName", "signup")] },
        return: { where: [eq("eventName", "query_run")] },
        grain: "week",
        periods: 2,
        filters: range("2026-10-05", "2026-11-02"),
      }),
      signal,
    );
    expect(result).toMatchObject({ ok: true, result: { data: rows } });
    expect(statements).toHaveLength(1);
    await handle.close();
  });

  it("refuses a funnel on a dataset that declares no events, without running it", async () => {
    const { dependencies, statements } = deps(funnelRows);
    const handle = createSemanticExecutionHandler(dependencies as never);
    const result = await handle(
      request({ ...funnel, dataset: "orders", filters: [eq("status", "paid")] }),
      signal,
    );
    expect(result).toMatchObject({ ok: false, failure: { category: "input-invalid" } });
    expect(statements).toHaveLength(0);
  });

  it("refuses a range over Core's 731-day ceiling, without running it", async () => {
    const { dependencies, statements } = deps(funnelRows);
    const handle = createSemanticExecutionHandler(dependencies as never);
    const result = await handle(
      request({ ...funnel, filters: range("2023-01-01", "2026-01-01") }),
      signal,
    );
    expect(result).toMatchObject({ ok: false, failure: { category: "input-invalid" } });
    expect(statements).toHaveLength(0);
  });

  it("refuses a funnel with no bounded time range", async () => {
    const { dependencies, statements } = deps(funnelRows);
    const handle = createSemanticExecutionHandler(dependencies as never);
    const result = await handle(request({ ...funnel, filters: [eq("plan", "pro")] }), signal);
    expect(result).toMatchObject({ ok: false, failure: { category: "input-invalid" } });
    expect(statements).toHaveLength(0);
  });

  it("uses an injected event executor when one is given", async () => {
    const executeEventOperation = vi.fn(async (input: { activationRevision: string }) => ({
      kind: "hypequery-semantic-invocation-result" as const,
      version: 1 as const,
      activationRevision: input.activationRevision,
      data: funnelRows,
      meta: { rowCount: funnelRows.length },
    }));
    const { dependencies } = deps([]);
    const handle = createSemanticExecutionHandler({
      ...dependencies,
      createPortableEventExecutor: () => executeEventOperation,
    } as never);
    const result = await handle(request(funnel), signal);
    expect(result).toMatchObject({ ok: true });
    expect(executeEventOperation).toHaveBeenCalledTimes(1);
    expect(executeEventOperation.mock.calls[0]![0]).toMatchObject({
      operation: { kind: "funnel", dataset: "activity" },
      constraints: [],
    });
  });
});

/**
 * A compilation goes through the same data plane as an execution and
 * returns the SQL it would send, sending nothing.
 */
describe("compiling a dataset query on the executor", () => {
  const signal = new AbortController().signal;
  const orders = {
    kind: "dataset",
    dataset: "orders",
    dimensions: ["status"],
    measures: ["revenue"],
    filters: [eq("status", "paid")],
  };

  it("returns the statement an execution sends, and runs nothing", async () => {
    const compiling = deps([]);
    const compiler = createSemanticExecutionHandler(compiling.dependencies as never);
    const compiled = await compiler.compile(request(orders), signal);
    expect(compiling.statements).toHaveLength(0);
    expect(compiled).toMatchObject({ ok: true, compilation: { activationRevision: REVISION } });
    if (!compiled.ok) throw new Error("expected a compilation");

    const running = deps([{ status: "paid", revenue: 10 }]);
    const runner = createSemanticExecutionHandler(running.dependencies as never);
    await runner(request(orders), signal);
    const sent = running.statements.at(-1)!;
    expect(compiled.compilation.sql).toBe(sent.sql);
    expect(compiled.compilation.parameters).toEqual(sent.params);
    expect(compiled.compilation.sql).toContain("analytics.orders");
    // A caller's value stays a bound parameter in the compilation too.
    expect(compiled.compilation.sql).not.toContain("paid");
    await compiler.close();
    await runner.close();
  });

  it("refuses what an execution refuses, before planning", async () => {
    const { dependencies, statements } = deps([]);
    const handle = createSemanticExecutionHandler(dependencies as never);
    const hidden = await handle.compile(
      request(orders, {
        fieldVisibility: {
          kind: "hypequery-field-visibility",
          version: 1,
          datasets: { orders: { dimensions: [], measures: ["revenue"] } },
        },
      }),
      signal,
    );
    expect(hidden).toMatchObject({
      ok: false,
      failure: { category: "input-invalid", path: "$.operation.dimensions[0]" },
    });
    const unknown = await handle.compile(request({ ...orders, measures: ["profit"] }), signal);
    expect(unknown).toMatchObject({ ok: false, failure: { category: "input-invalid" } });
    expect(statements).toHaveLength(0);
    await handle.close();
  });
});
