import { createHash } from "node:crypto";
import { validateCloudSemanticExecutionRequest } from "@hypequery-app/execution-contract";
import {
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentContractAnyVersion,
} from "@hypequery/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAdmissionController, DEFAULT_ADMISSION_LIMITS } from "./admission.js";
import { BlockedAddressError } from "./network-guard.js";
import {
  createSemanticExecutionHandler,
  executionTenant,
  EXECUTOR_CLICKHOUSE_SETTINGS,
  EXECUTOR_SATURATED_CODE,
  CLICKHOUSE_REQUEST_TIMEOUT_MS,
  invocationTimeBudget,
  invocationVersionFor,
  lowestVersionOperation,
} from "./execution.js";
import type { SqlClient } from "./state.js";

const REVISION = "a".repeat(64);
const OTHER_REVISION = "b".repeat(64);
const DRAFT_ID = "7a1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
const REQUEST_ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";

/**
 * A contract with one dataset. Deliberately minimal: these tests are about the
 * lookup, pinning, and connection lifecycle, not about planning.
 */
function contract(tenanted = false) {
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: "analytics.orders",
        tenant: tenanted ? { kind: "required", field: "tenant_id" } : { kind: "not-required" },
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
        filters: [{ name: "status", field: "status", operators: ["eq", "in"] }],
        relationships: [],
        endpoint: {
          access: { kind: "public" },
          tenant: tenanted
            ? { kind: "required", mode: "auto-inject", column: "tenant_id" }
            : { kind: "not-required" },
          path: "/api/analytics/datasets/orders/query",
        },
      },
    ],
  };
}

/**
 * A manifest that genuinely hashes to its bundle identity and declares the
 * contract's real identity. Built rather than hand-written because the
 * executor verifies both, and a fixture that dodged that would leave the
 * content-addressing check untested.
 */
/**
 * The same dataset as deployment contract 3 (RFC 0015): a segment, a window
 * measure and a time field, with the allow-list renamed `allowedFilters`.
 */
function contractV3(tenanted = false) {
  const base = contract(tenanted);
  const { filters, ...dataset } = base.datasets[0]!;
  return {
    ...base,
    version: 3,
    datasets: [
      {
        ...dataset,
        timeField: "createdAt",
        dimensions: [
          ...dataset.dimensions,
          {
            name: "createdAt",
            type: "timestamp",
            source: { kind: "column", column: "created_at" },
            filterable: true,
            groupable: true,
          },
        ],
        measures: [
          ...dataset.measures,
          {
            kind: "window",
            requiresTimeRange: true,
            name: "revenue7d",
            measure: "revenue",
            trailing: { amount: 7, unit: "day" },
          },
        ],
        allowedFilters: filters,
        segments: [
          {
            name: "paid",
            predicate: {
              kind: "comparison",
              operator: "eq",
              left: { kind: "reference", name: "status" },
              right: { kind: "literal", value: "paid" },
            },
          },
        ],
      },
    ],
  };
}

/**
 * The contract 2 dataset with a to-one relationship, `customer`, to a
 * `customers` dataset: RFC 0015's one-hop relationship measures
 * (`customer.customerCount`) are selectable through it.
 */
function contractWithCustomers() {
  const base = contract();
  const orders = base.datasets[0]!;
  return {
    ...base,
    datasets: [
      {
        ...orders,
        dimensions: [
          ...orders.dimensions,
          {
            name: "customerId",
            type: "string",
            source: { kind: "column", column: "customer_id" },
            filterable: true,
            groupable: true,
          },
        ],
        relationships: [
          {
            name: "customer",
            kind: "belongsTo",
            target: "customers",
            from: "customerId",
            to: "id",
            queryable: true,
          },
        ],
      },
      {
        name: "customers",
        source: "analytics.customers",
        tenant: { kind: "not-required" },
        dimensions: [
          {
            name: "id",
            type: "string",
            source: { kind: "column", column: "id" },
            filterable: true,
            groupable: true,
          },
        ],
        measures: [
          { name: "customerCount", aggregation: "countDistinct", field: "id", filters: [] },
        ],
        filters: [],
        relationships: [],
        endpoint: {
          access: { kind: "public" },
          tenant: { kind: "not-required" },
          path: "/api/analytics/datasets/customers/query",
        },
      },
    ],
  };
}

function storedBundle(tenanted = false, version: 2 | 3 | "related" = 2) {
  const contractBytes = prepareProtocolDeploymentContractAnyVersion(
    version === "related"
      ? contractWithCustomers()
      : version === 3
        ? contractV3(tenanted)
        : contract(tenanted),
  );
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
    bundleIdentity: manifest.identity,
    manifest: manifest.manifest,
    contract: contractBytes.contract,
  };
}

function request(overrides: Record<string, unknown> = {}) {
  return validateCloudSemanticExecutionRequest({
    kind: "hypequery-cloud-semantic-execution",
    version: 2,
    requestId: REQUEST_ID,
    target: { projectId: "project-1" },
    activationRevision: REVISION,
    principal: { subject: "credential-id", roles: [], scopes: [] },
    operation: { kind: "dataset", dataset: "orders", measures: ["revenue"] },
    ...overrides,
  });
}

/**
 * A stored secret's ID and the context it was encrypted under (the owner it is
 * bound to). The ID is opaque, so another generation may use another one.
 */
function secret(bindingId: string, organizationId = "org-1", id = bindingId) {
  return {
    secret_id: `clickhouse-credentials:${id}`,
    encryption_context: `clickhouse-credentials:${organizationId}:${bindingId}`,
  };
}

/**
 * A fake Postgres that answers the executor's two statements. Built from the
 * real SQL's shape so a change to the queries surfaces here rather than only
 * against a live database.
 */
function fakeSql(
  options: {
    release?: Record<string, unknown> | null;
    releaseIdentities?: readonly string[];
    connection?: Record<string, unknown> | null;
    connections?: readonly Record<string, unknown>[];
    /** The dataset is scoped by customer (a required tenant). */
    tenanted?: boolean;
    /** The stored release's deployment contract version, or contract 2 with a relationship. */
    contractVersion?: 2 | 3 | "related";
  } = {},
): SqlClient & { calls: string[]; queries: string[] } {
  const stored = storedBundle(options.tenanted, options.contractVersion);
  const release =
    options.release === undefined
      ? {
          project_id: "project-1",
          organization_id: "org-1",
          protocol_name: "acme:analytics",
          activation_revision: REVISION,
          release_identity: "d".repeat(64),
          bundle_identity: stored.bundleIdentity,
          manifest: stored.manifest,
          contract: stored.contract,
        }
      : options.release === null
        ? null
        : {
            ...options.release,
            bundle_identity: stored.bundleIdentity,
            manifest: stored.manifest,
            contract: stored.contract,
          };
  const connection =
    options.connection === undefined
      ? {
          host: "https://clickhouse.example.com",
          database: "analytics",
          username: "reader",
          ...secret(
            String((release as { project_id?: unknown } | null)?.project_id ?? "project-1"),
            String((release as { organization_id?: unknown } | null)?.organization_id ?? "org-1"),
          ),
          secret_updated_at: "2026-09-15T00:00:00.000Z",
          key_version: null,
          key_provider: "aws-kms",
          key_reference: "arn:aws:kms:eu-central-1:1:key/abc",
          encrypted_data_key: "ZGF0YS1rZXk=",
          iv: "aXZpdml2aXZpdg==",
          ciphertext: "Y2lwaGVy",
          auth_tag: "dGFn",
        }
      : options.connection;

  const calls: string[] = [];
  const queries: string[] = [];
  let releaseIndex = 0;
  let connectionIndex = 0;
  return {
    calls,
    queries,
    async query<T>(text: string): Promise<{ rows: T[] }> {
      queries.push(text);
      if (text.includes("clickhouse_connection")) {
        calls.push("connection");
        if (options.connections === undefined) {
          return { rows: (connection ? [{ ...connection }] : []) as T[] };
        }
        const rows =
          options.connections[Math.min(connectionIndex++, options.connections.length - 1)];
        return { rows: (rows ? [{ ...rows }] : []) as T[] };
      }

      calls.push("release");
      if (release === null || options.releaseIdentities === undefined) {
        return { rows: (release ? [release] : []) as T[] };
      }

      const rows = {
        ...release,
        release_identity:
          options.releaseIdentities[Math.min(releaseIndex++, options.releaseIdentities.length - 1)],
      };
      return { rows: (rows ? [rows] : []) as T[] };
    },
  };
}

function deps(overrides: Record<string, unknown> = {}) {
  const closes: string[] = [];
  const built: Array<Record<string, unknown>> = [];
  const decrypt = vi.fn(async () => JSON.stringify({ password: "decrypted-password" }));
  const base = {
    sql: fakeSql(),
    decryptor: { decrypt },
    probeReadonlyLevel: vi.fn(async () => 0 as const),
    auditSecretUse: vi.fn(),
    // No real ClickHouse client: telemetry.test.ts covers the adapter path.
    createClickHouseAdapter: vi.fn(() => ({ name: "clickhouse", query: vi.fn(async () => []) })),
    createQueryBuilder: vi.fn((config: Record<string, unknown>) => {
      built.push(config);
      return {
        close: vi.fn(async () => {
          closes.push(String(config.password));
        }),
      } as never;
    }),
    ...overrides,
  };
  return { ...base, closes, built, decrypt };
}

describe("semantic execution handler", () => {
  let signal: AbortSignal;

  beforeEach(() => {
    signal = new AbortController().signal;
  });

  // Decision 0002, and the reason the lookup joins on the project's
  // current revision rather than fetching the pinned one by key.
  it("refuses a stale activation without opening a connection", async () => {
    const dependencies = deps();
    const handle = createSemanticExecutionHandler(dependencies as never);

    const result = await handle(request({ activationRevision: OTHER_REVISION }), signal);

    expect(result).toMatchObject({
      ok: false,
      failure: { category: "stale-activation", code: "HQ_EXEC_ACTIVATION_NOT_CALLABLE" },
    });
    expect(dependencies.decrypt).not.toHaveBeenCalled();
    expect(dependencies.built).toHaveLength(0);
  });

  // Decision 0021: with CloudTrail's scope, this bounds who was reached.
  it("records each decrypt once per credential generation, never the value", async () => {
    const dependencies = deps();
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);
    await handle(request(), signal);

    expect(dependencies.decrypt).toHaveBeenCalledTimes(1);
    expect(dependencies.auditSecretUse.mock.calls).toEqual([
      [
        expect.objectContaining({
          event: "executor_secret_decrypted",
          organizationId: "org-1",
          projectId: "project-1",
          reason: "invocation",
        }),
      ],
    ]);
    expect(JSON.stringify(dependencies.auditSecretUse.mock.calls)).not.toContain(
      "decrypted-password",
    );
    await handle.close();
  });

  // Draft route: the pin is the draft's saved release identity, selected through
  // the draft inside the project and not checked against current_revision.
  it("runs a draft's saved release without the live stale-pin check", async () => {
    // The draft statement selects the release by the pinned identity itself.
    const sql = fakeSql({
      release: {
        project_id: "project-1",
        organization_id: "org-1",
        protocol_name: "acme:analytics",
        activation_revision: OTHER_REVISION,
        release_identity: OTHER_REVISION,
      },
    });
    const handle = createSemanticExecutionHandler(deps({ sql }) as never);

    const result = await handle(
      request({ activationRevision: OTHER_REVISION, draftId: DRAFT_ID }),
      signal,
    );

    expect(result).not.toMatchObject({ failure: { category: "stale-activation" } });
    expect(result).not.toMatchObject({ failure: { category: "not-found" } });
    expect(sql.calls).toEqual(["release", "connection"]);
    expect(sql.queries[0]).toContain("d.id = $3");
    expect(sql.queries[0]).toContain("r.identity = d.latest_release_identity");
    expect(sql.queries[0]).toContain("r.identity = $2");
    expect(sql.queries[0]).toContain("d.project_id = p.id");
    expect(sql.queries[0]).not.toContain("current_revision");
  });

  it("reports a draft or release outside the project as not found", async () => {
    const dependencies = deps({ sql: fakeSql({ release: null }) });
    const handle = createSemanticExecutionHandler(dependencies as never);

    const result = await handle(
      request({ activationRevision: OTHER_REVISION, draftId: DRAFT_ID }),
      signal,
    );

    expect(result).toMatchObject({ ok: false, failure: { category: "not-found" } });
    expect(dependencies.decrypt).not.toHaveBeenCalled();
  });

  it("keeps the active-release lookup when no draftId is present", async () => {
    const sql = fakeSql();
    const handle = createSemanticExecutionHandler(deps({ sql }) as never);

    await handle(request(), signal);

    expect(sql.queries[0]).toContain("p.current_revision");
    expect(sql.queries[0]).not.toContain("deployment_draft");
  });

  // A request refused for an unknown target should never have cost a KMS call.
  it("refuses an unknown target without decrypting anything", async () => {
    const dependencies = deps({ sql: fakeSql({ release: null }) });
    const handle = createSemanticExecutionHandler(dependencies as never);

    const result = await handle(request(), signal);

    expect(result).toMatchObject({ failure: { category: "not-found" } });
    expect(dependencies.decrypt).not.toHaveBeenCalled();
  });

  it("binds activation, release, and secret lookups to the requested project", async () => {
    const sql = fakeSql();
    const dependencies = deps({ sql });
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);

    expect(sql.queries[0]).toContain("WHERE p.id = $1");
    expect(sql.queries[0]).toContain("a.project_id = p.id");
    expect(sql.queries[0]).toContain("r.project_id = p.id");
    expect(sql.queries.join("\n")).not.toContain("deployment_environment");
    expect(sql.queries[1]).toContain("c.project_id = $1");
    expect(sql.queries[1]).toContain("s.organization_id = $2");
  });

  it("reports a missing ClickHouse connection as a configuration fault", async () => {
    const dependencies = deps({ sql: fakeSql({ connection: null }) });
    const handle = createSemanticExecutionHandler(dependencies as never);

    const result = await handle(request(), signal);

    expect(result).toMatchObject({
      failure: { category: "configuration-invalid", code: "HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED" },
    });
  });

  it("decrypts the stored JSON credential with its organization and owner context", async () => {
    const dependencies = deps();
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);

    expect(dependencies.decrypt).toHaveBeenCalledWith(
      expect.objectContaining({ keyProvider: "aws-kms" }),
      "clickhouse-credentials:org-1:project-1",
    );
    expect(dependencies.built[0]).toMatchObject({
      url: "https://clickhouse.example.com",
      database: "analytics",
      username: "reader",
      password: "decrypted-password",
      max_open_connections: DEFAULT_ADMISSION_LIMITS.maxConcurrentPerProject,
    });
  });

  /** Overrides every connection row the fake Postgres returns. */
  function withConnection(change: Record<string, unknown>) {
    const sql = fakeSql();
    const query = sql.query.bind(sql);
    sql.query = async <T>(text: string, values: readonly unknown[]) => {
      const result = await query<T>(text, values);
      if (text.includes("clickhouse_connection"))
        for (const row of result.rows) Object.assign(row as object, change);
      return result;
    };
    return sql;
  }

  // Migration 0073 kept pre-track-X secrets: their ID and context still name
  // the old environment, which legacy_environment_binding maps to the project.
  it("decrypts a migrated secret under the legacy environment bound to its project", async () => {
    const sql = withConnection({ ...secret("env-1"), legacy_environment_id: "env-1" });
    const dependencies = deps({ sql });
    await createSemanticExecutionHandler(dependencies as never)(request(), signal);
    expect(dependencies.decrypt).toHaveBeenCalledWith(
      expect.anything(),
      "clickhouse-credentials:org-1:env-1",
    );
    const statement = sql.queries.find((query) => query.includes("clickhouse_connection"));
    expect(statement).toContain("s.encryption_context");
    expect(statement).toContain(
      "LEFT JOIN legacy_environment_binding l ON l.project_id = c.project_id",
    );
  });

  it.each([
    // A migrated secret whose environment became another project.
    ["another project's legacy secret", { ...secret("env-2"), legacy_environment_id: "env-1" }],
    ["a legacy secret with no binding", { ...secret("env-1"), legacy_environment_id: null }],
    // Another project's secret re-pointed to this connection, same organisation.
    ["another project's secret", secret("project-2")],
    [
      "another project's secret, with a binding",
      { ...secret("project-2"), legacy_environment_id: "env-1" },
    ],
  ])("refuses %s before decryption", async (_, change) => {
    const dependencies = deps({ sql: withConnection(change) });
    const result = await createSemanticExecutionHandler(dependencies as never)(request(), signal);
    expect(result).toMatchObject({
      ok: false,
      failure: { code: "HQ_EXEC_CONNECTION_UNAVAILABLE" },
    });
    expect(dependencies.decrypt).not.toHaveBeenCalled();
    expect(dependencies.built).toHaveLength(0);
  });

  it.each([
    "clickhouse-credentials:org-2:project-1",
    "clickhouse-credentials:org-1:project-2",
    "other-purpose:org-1:project-1",
    "",
    null,
  ])("refuses a missing or invalid persisted binding before decryption: %j", async (context) => {
    const sql = fakeSql();
    const query = sql.query.bind(sql);
    sql.query = async <T>(text: string, values: readonly unknown[]) => {
      const result = await query<T>(text, values);
      if (text.includes("clickhouse_connection"))
        for (const row of result.rows)
          Object.assign(row as object, { encryption_context: context });
      return result;
    };
    const dependencies = deps({ sql });
    const result = await createSemanticExecutionHandler(dependencies as never)(request(), signal);
    expect(result.ok).toBe(false);
    expect(dependencies.decrypt).not.toHaveBeenCalled();
    expect(dependencies.built).toHaveLength(0);
  });

  it("rejects mismatched context metadata even when the connection generation is cached", async () => {
    const sql = fakeSql();
    const query = sql.query.bind(sql);
    let reads = 0;
    sql.query = async <T>(text: string, values: readonly unknown[]) => {
      const result = await query<T>(text, values);
      if (text.includes("clickhouse_connection"))
        for (const row of result.rows)
          Object.assign(row as object, {
            encryption_context:
              ++reads === 1
                ? "clickhouse-credentials:org-1:project-1"
                : "clickhouse-credentials:org-1:project-2",
          });
      return result;
    };
    const dependencies = deps({ sql });
    const handle = createSemanticExecutionHandler(dependencies as never);
    await handle(request(), signal);
    const result = await handle(request(), signal);
    expect(result).toMatchObject({
      ok: false,
      failure: { code: "HQ_EXEC_CONNECTION_UNAVAILABLE" },
    });
    expect(dependencies.decrypt).toHaveBeenCalledTimes(1);
    expect(dependencies.built).toHaveLength(1);
    await handle.close();
  });

  // Without both settings ClickHouse keeps running a query after its client
  // aborts; see EXECUTOR_CLICKHOUSE_SETTINGS.
  it("opens read-only connections that ClickHouse cancels on client close", async () => {
    const dependencies = deps();
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);

    expect(dependencies.built[0]).toMatchObject({
      clickhouse_settings: { readonly: "2", cancel_http_readonly_queries_on_client_close: 1 },
    });
    expect(EXECUTOR_CLICKHOUSE_SETTINGS).toEqual({
      readonly: "2",
      cancel_http_readonly_queries_on_client_close: 1,
    });
  });

  // Every query carries the per-query resource limits.
  it("sends per-query resource limits on every connection", async () => {
    const dependencies = deps({
      queryLimits: {
        maxExecutionSeconds: 10,
        maxThreads: 2,
        maxMemoryBytes: 1024 ** 3,
        maxResultRows: 10_001,
        maxResultBytes: 1024 ** 2,
      },
    });
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);

    expect(dependencies.built[0]).toMatchObject({
      clickhouse_settings: {
        readonly: "2",
        max_execution_time: 10,
        max_threads: 2,
        max_memory_usage: String(1024 ** 3),
        max_result_rows: "10001",
        result_overflow_mode: "throw",
      },
    });
  });

  // `readonly = 1` refuses any setting that differs from the user's profile,
  // including the executor's own `readonly = 2` (measured against 26.9).
  it("sends no settings to a readonly = 1 user, and asks for server-default integers", async () => {
    const dependencies = deps({ probeReadonlyLevel: vi.fn(async () => 1 as const) });
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);

    expect(dependencies.built[0]).toMatchObject({
      clickhouse_settings: {},
      integerJsonEncoding: "server-default",
    });
    expect(Object.keys(dependencies.built[0]!.clickhouse_settings as object)).toHaveLength(0);
  });

  it.each([0, 2] as const)("sends the full settings to a readonly = %i user", async (level) => {
    const dependencies = deps({ probeReadonlyLevel: vi.fn(async () => level) });
    await createSemanticExecutionHandler(dependencies as never)(request(), signal);

    expect(dependencies.built[0]).toMatchObject({
      clickhouse_settings: {
        readonly: "2",
        cancel_http_readonly_queries_on_client_close: 1,
        max_execution_time: 25,
      },
    });
    expect(dependencies.built[0]).not.toHaveProperty("integerJsonEncoding");
  });

  it("probes once per pool, with the decrypted credential and the guarded agent", async () => {
    const probeReadonlyLevel = vi.fn(async () => 2 as const);
    const dependencies = deps({ probeReadonlyLevel });
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);
    await handle(request(), signal);

    expect(probeReadonlyLevel).toHaveBeenCalledTimes(1);
    expect(probeReadonlyLevel).toHaveBeenCalledWith(
      expect.objectContaining({
        username: "reader",
        password: "decrypted-password",
        agent: dependencies.built[0]!.http_agent,
      }),
    );
  });

  it("reports a failed probe as unavailable and builds no pool", async () => {
    const dependencies = deps({
      probeReadonlyLevel: vi.fn(async () => {
        throw new Error("ECONNRESET 203.0.113.9");
      }),
    });

    const result = await createSemanticExecutionHandler(dependencies as never)(request(), signal);

    expect(result).toMatchObject({
      ok: false,
      failure: { category: "executor-unavailable", code: "HQ_EXEC_CONNECTION_UNAVAILABLE" },
    });
    expect(dependencies.built).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain("203.0.113.9");
  });

  // A connection's maximum query time, and a dashboard's longer request.
  describe("maximum query time", () => {
    /** Runs one invocation; reports its deadline and the settings its query carried. */
    async function observe(
      options: {
        maxQuerySeconds?: number | null;
        timeoutMs?: number;
        readonly?: 0 | 1 | 2;
      } = {},
    ) {
      const inner = vi.fn(async () => []);
      let adapter: { query: (sql: string) => Promise<unknown> } | undefined;
      const deadlines: Array<number | undefined> = [];
      const factory = vi.fn(() => async (input: { budget: { deadlineMs?: number } }) => {
        deadlines.push(input.budget.deadlineMs);
        await adapter!.query("SELECT 1");
        return [];
      });
      const base = deps();
      const dependencies = deps({
        sql: fakeSql({
          connection: {
            ...((await base.sql.query<Record<string, unknown>>("FROM clickhouse_connection", []))
              .rows[0] as Record<string, unknown>),
            max_query_seconds: options.maxQuerySeconds ?? null,
          },
        }),
        probeReadonlyLevel: vi.fn(async () => options.readonly ?? 2),
        createClickHouseAdapter: vi.fn(() => ({ name: "clickhouse", query: inner })),
        createQueryBuilder: vi.fn((config: { adapter: typeof adapter }) => {
          adapter = config.adapter;
          base.built.push(config as never);
          return { close: vi.fn(async () => {}) } as never;
        }),
        createPortableSemanticExecutor: factory,
      });
      const handle = createSemanticExecutionHandler(dependencies as never);
      await handle(
        request(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        signal,
      );
      await handle.close();
      const sent = (inner.mock.calls[0] as unknown[] | undefined)?.[2] as
        { clickhouseSettings?: Record<string, unknown> } | undefined;
      return { deadline: deadlines[0], settings: sent?.clickhouseSettings, built: base.built };
    }

    it("keeps today's 30 s deadline and the pool's 25 s limit when the connection sets none", async () => {
      const seen = await observe();
      expect(seen.deadline).toBe(30_000);
      expect(seen.settings).toBeUndefined();
      expect(seen.built[0]).toMatchObject({ clickhouse_settings: { max_execution_time: 25 } });
    });

    it("treats an explicit 30 s like the default", async () => {
      const seen = await observe({ maxQuerySeconds: 30 });
      expect(seen.deadline).toBe(30_000);
      expect(seen.settings).toBeUndefined();
    });

    it("runs to the connection's limit, with ClickHouse stopping 5 s inside it", async () => {
      const seen = await observe({ maxQuerySeconds: 120 });
      expect(seen.deadline).toBe(120_000);
      expect(seen.settings).toEqual({ max_execution_time: 115 });
    });

    it("gives a dashboard's request the longer of 120 s and the connection's limit", async () => {
      expect(await observe({ timeoutMs: 120_000 })).toMatchObject({
        deadline: 120_000,
        settings: { max_execution_time: 115 },
      });
      expect(await observe({ maxQuerySeconds: 300, timeoutMs: 120_000 })).toMatchObject({
        deadline: 300_000,
        settings: { max_execution_time: 295 },
      });
    });

    it("adds no setting for a readonly = 1 user, but still waits the longer deadline", async () => {
      const seen = await observe({ maxQuerySeconds: 120, readonly: 1 });
      expect(seen.deadline).toBe(120_000);
      expect(seen.settings).toBeUndefined();
    });

    it("never lets the ClickHouse client cut a long query off before its deadline", async () => {
      const seen = await observe();
      expect(seen.built[0]).toMatchObject({ request_timeout: CLICKHOUSE_REQUEST_TIMEOUT_MS });
      expect(CLICKHOUSE_REQUEST_TIMEOUT_MS).toBeGreaterThan(300_000);
    });

    it("keeps an injected deadline when nothing asks for longer", () => {
      expect(invocationTimeBudget(null, undefined, 50)).toEqual({ deadlineMs: 50 });
      expect(invocationTimeBudget(60, undefined, 50)).toEqual({
        deadlineMs: 60_000,
        maxExecutionSeconds: 55,
      });
    });
  });

  // Through the real data plane: a limit ClickHouse enforced reaches the caller
  // as a closed, correctable failure without ClickHouse's own text.
  it("reports a query stopped by a resource limit as budget-exceeded", async () => {
    const stopped = vi.fn(() => async () => {
      throw Object.assign(
        new Error(
          "Timeout exceeded: elapsed 25.1 seconds, maximum: 25. SELECT email FROM customers",
        ),
        { code: "159", type: "TIMEOUT_EXCEEDED" },
      );
    });
    const handle = createSemanticExecutionHandler(
      deps({ createPortableSemanticExecutor: stopped }) as never,
    );

    const result = await handle(request(), signal);

    expect(result).toMatchObject({
      ok: false,
      failure: {
        category: "budget-exceeded",
        code: "HQ_EXEC_QUERY_TIME_LIMIT",
        retryable: false,
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/Timeout exceeded|SELECT|customers/);
  });

  // An embed token's permission set and constraints cross the
  // envelope and are enforced here, by Core's data plane (RFC 0019).
  describe("field visibility and enforced constraints", () => {
    const hidesStatus = {
      kind: "hypequery-field-visibility",
      version: 1,
      datasets: { orders: { dimensions: [], measures: ["revenue"] } },
    };
    const statusIsPaid = {
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "status" },
      right: { kind: "literal", value: "paid" },
    };

    function capturing() {
      const operations: unknown[] = [];
      const factory = vi.fn(() => async (input: { operation: unknown }) => {
        operations.push(input.operation);
        return [];
      });
      return { operations, factory };
    }

    it("refuses a hidden field exactly like an unknown one, before running anything", async () => {
      const { operations, factory } = capturing();
      const handle = createSemanticExecutionHandler(
        deps({ createPortableSemanticExecutor: factory }) as never,
      );
      const hidden = await handle(
        request({
          fieldVisibility: hidesStatus,
          operation: { kind: "dataset", dataset: "orders", dimensions: ["status"] },
        }),
        signal,
      );
      const unknown = await handle(
        request({
          operation: { kind: "dataset", dataset: "orders", dimensions: ["no_such_field"] },
        }),
        signal,
      );
      expect(hidden).toMatchObject({ ok: false, failure: { category: "input-invalid" } });
      expect(unknown).toMatchObject({ ok: false, failure: { category: "input-invalid" } });
      if (hidden.ok || unknown.ok) throw new Error("expected refusals");
      expect(hidden.failure.code).toBe(unknown.failure.code);
      expect(operations).toEqual([]);
    });

    it("refuses a dataset the permission set hides as not found", async () => {
      const handle = createSemanticExecutionHandler(deps() as never);
      const result = await handle(
        request({ fieldVisibility: { ...hidesStatus, datasets: {} } }),
        signal,
      );
      expect(result).toMatchObject({ ok: false, failure: { category: "not-found" } });
    });

    // Datasets limited to groups a member isn't in: the web app sends the ones left open.
    describe("a dataset closed to the member asking", () => {
      const ordersOnly = {
        kind: "hypequery-field-visibility",
        version: 1,
        datasets: { orders: { dimensions: "*", measures: "*" } },
      };
      const run = async (operation: Record<string, unknown>, limited = true) => {
        const { operations, factory } = capturing();
        const handle = createSemanticExecutionHandler(
          deps({
            sql: fakeSql({ contractVersion: "related" }),
            createPortableSemanticExecutor: factory,
          }) as never,
        );
        const result = await handle(
          request({
            customers: "all",
            caller: "member",
            ...(limited ? { fieldVisibility: ordersOnly } : {}),
            operation: { kind: "dataset", ...operation },
          }),
          signal,
        );
        return { result, ran: operations.length };
      };

      it("is refused exactly as one that doesn't exist, across every customer too", async () => {
        const closed = await run({ dataset: "customers", measures: ["customerCount"] });
        const unknown = await run({ dataset: "no_such", measures: ["customerCount"] });
        expect(closed).toEqual(unknown);
        expect(closed.result).toMatchObject({ ok: false, failure: { category: "not-found" } });
        expect(closed.ran).toBe(0);
        // Someone with access gets their answer.
        const open = await run({ dataset: "customers", measures: ["customerCount"] }, false);
        expect(open.ran).toBe(1);
      });

      it("can't be reached through a join from an open one, by any part of the query", async () => {
        const orders = { dataset: "orders", measures: ["revenue"] };
        const joined = { kind: "reference", name: "customer.id" };
        for (const part of [
          { dimensions: ["customer.id"] },
          { measures: ["customer.customerCount"] },
          {
            filters: [
              {
                kind: "comparison",
                operator: "eq",
                left: joined,
                right: { kind: "literal", value: "x" },
              },
            ],
          },
          { dimensions: ["customer.id"], orderBy: [{ field: "customer.id", direction: "asc" }] },
        ]) {
          const refused = await run({ ...orders, ...part });
          expect(refused.ran, JSON.stringify(part)).toBe(0);
          expect(refused.result).toMatchObject({
            ok: false,
            failure: { category: "input-invalid" },
          });
        }
        // The same join runs for someone with access, and the open dataset for both.
        expect((await run({ ...orders, dimensions: ["customer.id"] }, false)).ran).toBe(1);
        const drawn = { ...orders, measures: ["customer.customerCount"] };
        expect((await run(drawn, false)).ran).toBe(1);
        expect((await run(orders)).ran).toBe(1);
      });
    });

    it("ANDs the constraints onto the caller's filters, even on a hidden filter", async () => {
      const { operations, factory } = capturing();
      const handle = createSemanticExecutionHandler(
        deps({ createPortableSemanticExecutor: factory }) as never,
      );
      const result = await handle(
        request({ fieldVisibility: hidesStatus, constraints: [statusIsPaid] }),
        signal,
      );
      // It reached execution (the stub's empty result is then refused as output).
      expect(result).not.toMatchObject({ failure: { category: "input-invalid" } });
      expect(operations).toHaveLength(1);
      expect(JSON.stringify(operations[0])).toContain('"paid"');
    });

    it("refuses a constraint the dataset can't enforce as forbidden, without running it", async () => {
      const { operations, factory } = capturing();
      const handle = createSemanticExecutionHandler(
        deps({ createPortableSemanticExecutor: factory }) as never,
      );
      const result = await handle(
        request({
          constraints: [{ ...statusIsPaid, left: { kind: "reference", name: "region" } }],
        }),
        signal,
      );
      expect(result).toMatchObject({
        ok: false,
        failure: { category: "forbidden", code: "HQ_SEMANTIC_CONSTRAINT_UNENFORCEABLE" },
      });
      expect(JSON.stringify(result)).not.toContain("region");
      expect(operations).toEqual([]);
    });
  });

  describe("every customer at once (decision 0022)", () => {
    function capturingTenant() {
      const tenants: unknown[] = [];
      const factory = vi.fn(() => async (input: { tenant?: unknown }) => {
        tenants.push(input.tenant);
        return [];
      });
      return { tenants, factory };
    }

    it("hands the data layer every customer for a member, and one customer otherwise", async () => {
      const { tenants, factory } = capturingTenant();
      const handle = createSemanticExecutionHandler(
        deps({
          sql: fakeSql({ tenanted: true }),
          createPortableSemanticExecutor: factory,
        }) as never,
      );
      await handle(request({ customers: "all", caller: "member" }), signal);
      await handle(request({ tenantId: "customer-42" }), signal);
      expect(tenants).toEqual([{ scope: "all" }, "customer-42"]);
    });

    it("still requires a tenant when a request names neither", async () => {
      const { tenants, factory } = capturingTenant();
      const handle = createSemanticExecutionHandler(
        deps({
          sql: fakeSql({ tenanted: true }),
          createPortableSemanticExecutor: factory,
        }) as never,
      );
      const result = await handle(request(), signal);
      expect(result).toMatchObject({ ok: false, failure: { code: "HQ_SEMANTIC_TENANT_REQUIRED" } });
      expect(tenants).toEqual([]);
    });

    it("re-checks the envelope's rule instead of trusting it ran", () => {
      const forged = { ...request(), customers: "all", caller: "credential" } as never;
      expect(() => executionTenant(forged)).toThrow();
      const withTenant = {
        ...request({ tenantId: "customer-42" }),
        customers: "all",
        caller: "member",
      } as never;
      expect(() => executionTenant(withTenant)).toThrow();
    });
  });

  it("still reports other execution errors generically", async () => {
    const broken = vi.fn(() => async () => {
      throw Object.assign(new Error("Something odd about analytics.orders"), { code: "999" });
    });
    const handle = createSemanticExecutionHandler(
      deps({ createPortableSemanticExecutor: broken }) as never,
    );

    const result = await handle(request(), signal);

    expect(result).toMatchObject({ ok: false, failure: { category: "executor-failed" } });
    expect(JSON.stringify(result)).not.toContain("analytics.orders");
  });

  it("names a missing table by code, without ClickHouse's text", async () => {
    const broken = vi.fn(() => async () => {
      throw Object.assign(new Error("Table analytics.orders does not exist"), { code: "60" });
    });
    const handle = createSemanticExecutionHandler(
      deps({ createPortableSemanticExecutor: broken }) as never,
    );

    const result = await handle(request(), signal);

    expect(JSON.stringify(result)).not.toContain("does not exist");
    expect(JSON.stringify(result)).not.toContain("analytics.orders");
    // Core keeps the code and category; the app's Logs explain it by code.
    expect(result).toMatchObject({
      ok: false,
      failure: { category: "configuration-invalid", code: "HQ_EXEC_UNKNOWN_TABLE" },
    });
  });

  // SSRF: a customer host may not point the executor at its own network.
  it("refuses a ClickHouse host that is a private address, before decrypting", async () => {
    const dependencies = deps({
      sql: fakeSql({
        connection: {
          host: "http://169.254.170.2:8123",
          database: "analytics",
          username: "reader",
          ...secret("project-1", "org-1", "secret-1"),
          secret_updated_at: "2026-09-15T00:00:00.000Z",
          key_version: null,
          key_provider: "aws-kms",
          key_reference: "arn:aws:kms:eu-central-1:1:key/abc",
          encrypted_data_key: "ZGF0YS1rZXk=",
          iv: "aXZpdml2aXZpdg==",
          ciphertext: "Y2lwaGVy",
          auth_tag: "dGFn",
        },
      }),
    });
    const handle = createSemanticExecutionHandler(dependencies as never);

    const result = await handle(request(), signal);

    expect(result).toMatchObject({
      ok: false,
      failure: {
        category: "configuration-invalid",
        code: "HQ_EXEC_CLICKHOUSE_ADDRESS_BLOCKED",
        retryable: false,
      },
    });
    expect(dependencies.decrypt).not.toHaveBeenCalled();
    expect(dependencies.built).toHaveLength(0);
  });

  it("connects through the address-checking agent unless development allows private hosts", async () => {
    const guarded = deps();
    await createSemanticExecutionHandler(guarded as never)(request(), signal);
    const development = deps({ allowPrivateClickHouse: true });
    await createSemanticExecutionHandler(development as never)(request(), signal);

    expect(guarded.built[0]!.http_agent).toBeDefined();
    expect(development.built[0]!.http_agent).toBeUndefined();
  });

  // The host's DNS changed after the pool was built.
  it("reports a socket refused mid-query as the customer's configuration", async () => {
    const refused = vi.fn(() => async () => {
      throw new Error("connect failed", { cause: new BlockedAddressError() });
    });
    const handle = createSemanticExecutionHandler(
      deps({ createPortableSemanticExecutor: refused }) as never,
    );

    const result = await handle(request(), signal);

    expect(result).toMatchObject({
      ok: false,
      failure: { category: "configuration-invalid", code: "HQ_EXEC_CLICKHOUSE_ADDRESS_BLOCKED" },
    });
  });

  it("bounds each ClickHouse pool to the configured socket limit", async () => {
    const dependencies = deps({ maxOpenConnectionsPerPool: 3 });
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);

    expect(dependencies.built[0]).toMatchObject({ max_open_connections: 3 });
  });

  // A request refused for capacity costs neither a KMS call nor a
  // socket, and says so in a closed, retryable failure.
  it("refuses a saturated instance before decrypting a credential", async () => {
    const admission = createAdmissionController({
      ...DEFAULT_ADMISSION_LIMITS,
      maxConcurrent: 1,
      maxConcurrentPerOrganization: 1,
      maxConcurrentPerProject: 1,
      maxQueued: 0,
    });
    const holder = await admission.acquire({ organizationId: "org-1", projectId: "project-1" });
    const onAdmissionRefused = vi.fn();
    const dependencies = deps({ admission, onAdmissionRefused });
    const handle = createSemanticExecutionHandler(dependencies as never);

    const result = await handle(request(), signal);

    expect(result).toMatchObject({
      ok: false,
      failure: { category: "executor-unavailable", code: EXECUTOR_SATURATED_CODE, retryable: true },
    });
    expect(dependencies.decrypt).not.toHaveBeenCalled();
    expect(dependencies.built).toHaveLength(0);
    expect(onAdmissionRefused).toHaveBeenCalledWith({
      event: "executor_admission_refused",
      requestId: REQUEST_ID,
      organizationId: "org-1",
      projectId: "project-1",
      reason: "queue-full",
      waitedMs: 0,
      inFlight: 1,
      queued: 0,
    });
    if (holder.admitted) holder.release();
  });

  it("releases its admission slot when execution finishes or fails", async () => {
    const admission = createAdmissionController(DEFAULT_ADMISSION_LIMITS);
    const failing = vi.fn(() => async () => {
      throw new Error("boom");
    });
    const handle = createSemanticExecutionHandler(deps({ admission }) as never);
    const broken = createSemanticExecutionHandler(
      deps({ admission, createPortableSemanticExecutor: failing }) as never,
    );

    await handle(request(), signal);
    await broken(request(), signal).catch(() => undefined);

    expect(admission.snapshot()).toEqual({ inFlight: 0, queued: 0 });
  });

  it("reports a request cancelled while queued as cancelled, not saturated", async () => {
    const admission = createAdmissionController({
      ...DEFAULT_ADMISSION_LIMITS,
      maxConcurrent: 1,
      maxConcurrentPerOrganization: 1,
      maxConcurrentPerProject: 1,
    });
    const holder = await admission.acquire({ organizationId: "org-1", projectId: "project-1" });
    const onAdmissionRefused = vi.fn();
    const handle = createSemanticExecutionHandler(deps({ admission, onAdmissionRefused }) as never);
    const controller = new AbortController();

    const pending = handle(request(), controller.signal);
    await vi.waitFor(() => expect(admission.snapshot().queued).toBe(1));
    controller.abort();

    await expect(pending).resolves.toMatchObject({ failure: { category: "cancelled" } });
    expect(onAdmissionRefused).not.toHaveBeenCalled();
    if (holder.admitted) holder.release();
  });

  it("reuses one connection across requests for the same credential", async () => {
    const dependencies = deps();
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);
    await handle(request(), signal);

    expect(dependencies.built).toHaveLength(1);
    expect(dependencies.decrypt).toHaveBeenCalledTimes(1);
  });

  it("reuses the rebuilt catalog for the same release and connection", async () => {
    const buildExecutor = vi.fn(() => async (input: { activationRevision: string }) => ({
      kind: "hypequery-semantic-invocation-result" as const,
      version: 1 as const,
      activationRevision: input.activationRevision,
      data: [],
      meta: { rowCount: 0 },
    }));
    const dependencies = deps({ createPortableSemanticExecutor: buildExecutor });
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);
    await handle(request(), signal);

    expect(buildExecutor).toHaveBeenCalledTimes(1);
  });

  it("separates catalogs by release identity and bounds them with LRU eviction", async () => {
    const firstRelease = "d".repeat(64);
    const secondRelease = "e".repeat(64);
    const sql = fakeSql({ releaseIdentities: [firstRelease, secondRelease, firstRelease] });
    const buildExecutor = vi.fn(() => async (input: { activationRevision: string }) => ({
      kind: "hypequery-semantic-invocation-result" as const,
      version: 1 as const,
      activationRevision: input.activationRevision,
      data: [],
      meta: { rowCount: 0 },
    }));
    const dependencies = deps({
      sql,
      maxCachedCatalogs: 1,
      createPortableSemanticExecutor: buildExecutor,
    });
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);
    await handle(request(), signal);
    await handle(request(), signal);

    expect(buildExecutor).toHaveBeenCalledTimes(3);
  });

  it("rebuilds a cached executor after its connection has been evicted", async () => {
    const original = fakeSql();
    let connectionIndex = 0;
    const sql = {
      async query<T>(text: string) {
        const result = await original.query<Record<string, unknown>>(text);
        if (text.includes("clickhouse_connection")) {
          result.rows[0] = {
            ...result.rows[0],
            ...secret(
              "project-1",
              "org-1",
              ["secret-1", "secret-2", "secret-1"][connectionIndex++]!,
            ),
          };
        }
        return result as { rows: T[] };
      },
    };
    const closed = new WeakSet<object>();
    const createQueryBuilder = vi.fn(() => {
      const builder = {
        close: async () => {
          closed.add(builder);
        },
      };
      return builder;
    });
    const createPortableSemanticExecutor = vi.fn(
      ({ queryBuilder }) =>
        async (input: { activationRevision: string }) => {
          if (closed.has(queryBuilder)) throw new Error("Connection has been closed");
          return {
            kind: "hypequery-semantic-invocation-result" as const,
            version: 1 as const,
            activationRevision: input.activationRevision,
            data: [],
            meta: { rowCount: 0 },
          };
        },
    );
    const handle = createSemanticExecutionHandler(
      deps({
        sql,
        maxCachedConnections: 1,
        maxCachedCatalogs: 4,
        createQueryBuilder,
        createPortableSemanticExecutor,
      }) as never,
    );

    expect((await handle(request(), signal)).ok).toBe(true);
    expect((await handle(request(), signal)).ok).toBe(true);
    expect((await handle(request(), signal)).ok).toBe(true);
    expect(createPortableSemanticExecutor).toHaveBeenCalledTimes(3);
    await handle.close();
  });

  it("keeps an in-flight query alive while another credential evicts its pool", async () => {
    const original = fakeSql();
    let connectionIndex = 0;
    const sql = {
      async query<T>(text: string) {
        const result = await original.query<Record<string, unknown>>(text);
        if (text.includes("clickhouse_connection")) {
          result.rows[0] = {
            ...result.rows[0],
            ...secret("project-1", "org-1", ["secret-1", "secret-2"][connectionIndex++]!),
          };
        }
        return result as { rows: T[] };
      },
    };
    const builders: Array<{ close: ReturnType<typeof vi.fn> }> = [];
    const createQueryBuilder = vi.fn(() => {
      const builder = { close: vi.fn(async () => undefined) };
      builders.push(builder);
      return builder;
    });
    let markFirstStarted!: () => void;
    let releaseFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    const firstMayFinish = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const createPortableSemanticExecutor = vi.fn(
      ({ queryBuilder }) =>
        async (input: { activationRevision: string }) => {
          if (queryBuilder === builders[0]) {
            markFirstStarted();
            await firstMayFinish;
          }
          if (queryBuilder.close.mock.calls.length > 0) {
            throw new Error("Connection closed during execution");
          }
          return {
            kind: "hypequery-semantic-invocation-result" as const,
            version: 1 as const,
            activationRevision: input.activationRevision,
            data: [],
            meta: { rowCount: 0 },
          };
        },
    );
    const handle = createSemanticExecutionHandler(
      deps({
        sql,
        maxCachedConnections: 1,
        createQueryBuilder,
        createPortableSemanticExecutor,
      }) as never,
    );

    const first = handle(request(), signal);
    await firstStarted;
    expect((await handle(request(), signal)).ok).toBe(true);
    expect(builders).toHaveLength(2);
    expect(builders[0]?.close).not.toHaveBeenCalled();

    releaseFirst();
    expect((await first).ok).toBe(true);
    await vi.waitFor(() => expect(builders[0]?.close).toHaveBeenCalledTimes(1));
    await handle.close();
    expect(builders[1]?.close).toHaveBeenCalledTimes(1);
  });

  it("does not reuse a catalog executor across credential generations", async () => {
    const storedConnection = {
      host: "https://clickhouse.example.com",
      database: "analytics",
      username: "reader",
      key_version: null,
      key_provider: "aws-kms",
      key_reference: "arn:aws:kms:eu-central-1:1:key/abc",
      encrypted_data_key: "ZGF0YS1rZXk=",
      iv: "aXZpdml2aXZpdg==",
      ciphertext: "Y2lwaGVy",
      auth_tag: "dGFn",
    };
    const sql = fakeSql({
      connections: [
        {
          ...storedConnection,
          ...secret("project-1", "org-1", "secret-1"),
          secret_updated_at: "2026-09-15T00:00:00.000Z",
        },
        {
          ...storedConnection,
          ...secret("project-1", "org-1", "secret-2"),
          secret_updated_at: "2026-09-16T00:00:00.000Z",
        },
      ],
    });
    const buildExecutor = vi.fn(() => async (input: { activationRevision: string }) => ({
      kind: "hypequery-semantic-invocation-result" as const,
      version: 1 as const,
      activationRevision: input.activationRevision,
      data: [],
      meta: { rowCount: 0 },
    }));
    const dependencies = deps({ sql, createPortableSemanticExecutor: buildExecutor });
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);
    await handle(request(), signal);

    expect(buildExecutor).toHaveBeenCalledTimes(2);
    expect(dependencies.built).toHaveLength(2);
  });

  // Rotation must not keep serving from a pool built with the old password,
  // and must not leave that pool open until the LRU happens to evict it.
  it("builds a new connection when the credential rotates, and closes the old one", async () => {
    const storedConnection = {
      host: "https://clickhouse.example.com",
      database: "analytics",
      username: "reader",
      key_version: null,
      key_provider: "aws-kms",
      key_reference: "arn:aws:kms:eu-central-1:1:key/abc",
      encrypted_data_key: "ZGF0YS1rZXk=",
      iv: "aXZpdml2aXZpdg==",
      ciphertext: "Y2lwaGVy",
      auth_tag: "dGFn",
    };
    const decrypt = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ password: "old-password" }))
      .mockResolvedValue(JSON.stringify({ password: "new-password" }));
    const dependencies = deps({
      decryptor: { decrypt },
      sql: fakeSql({
        connections: [
          {
            ...storedConnection,
            ...secret("project-1", "org-1", "secret-1"),
            secret_updated_at: "2026-09-15T00:00:00.000Z",
          },
          {
            ...storedConnection,
            ...secret("project-1", "org-1", "secret-2"),
            secret_updated_at: "2026-09-16T00:00:00.000Z",
          },
        ],
      }),
    });
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);
    await handle(request(), signal);
    await handle(request(), signal);

    expect(dependencies.built.map((config) => config.password)).toEqual([
      "old-password",
      "new-password",
    ]);
    await vi.waitFor(() => expect(dependencies.closes).toEqual(["old-password"]));
  });

  // The app changes the default database without re-sealing the secret, so the
  // secret's generation alone can't tell the two pools apart.
  it("builds a new pool when the default database changes, and closes the old one", async () => {
    const storedConnection = {
      host: "https://clickhouse.example.com",
      username: "reader",
      ...secret("project-1"),
      secret_updated_at: "2026-09-15T00:00:00.000Z",
      key_version: null,
      key_provider: "aws-kms",
      key_reference: "arn:aws:kms:eu-central-1:1:key/abc",
      encrypted_data_key: "ZGF0YS1rZXk=",
      iv: "aXZpdml2aXZpdg==",
      ciphertext: "Y2lwaGVy",
      auth_tag: "dGFn",
    };
    const dependencies = deps({
      sql: fakeSql({
        connections: [
          { ...storedConnection, database: "analytics" },
          { ...storedConnection, database: "warehouse" },
        ],
      }),
    });
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);
    await handle(request(), signal);
    await handle(request(), signal);

    expect(dependencies.built.map((config) => config.database)).toEqual(["analytics", "warehouse"]);
    await vi.waitFor(() => expect(dependencies.closes).toHaveLength(1));
    await handle.close();
  });

  it("decrypts once when concurrent requests all miss the cache", async () => {
    let unblock!: () => void;
    const blocked = new Promise<void>((resolve) => (unblock = resolve));
    const decrypt = vi.fn(async () => {
      await blocked;
      return JSON.stringify({ password: "decrypted-password" });
    });
    const dependencies = deps({ decryptor: { decrypt } });
    const handle = createSemanticExecutionHandler(dependencies as never);

    const running = Array.from({ length: 5 }, () => handle(request(), signal));
    await vi.waitFor(() => expect(decrypt).toHaveBeenCalled());
    unblock();
    const results = await Promise.all(running);

    // Every one got a connection: the fake builder then fails the query itself.
    expect(results.map((result) => (result.ok ? "ok" : result.failure.code))).toEqual(
      Array(5).fill("HQ_SEMANTIC_EXECUTION_FAILED"),
    );
    expect(decrypt).toHaveBeenCalledTimes(1);
    expect(dependencies.auditSecretUse).toHaveBeenCalledTimes(1);
    expect(dependencies.built).toHaveLength(1);
    await handle.close();
  });

  it("fails every waiter of a build whose decrypt fails, without decrypting again", async () => {
    let fail!: (error: Error) => void;
    const decrypt = vi.fn(() => new Promise<string>((_, reject) => (fail = reject)));
    const dependencies = deps({ decryptor: { decrypt } });
    const handle = createSemanticExecutionHandler(dependencies as never);

    const running = Array.from({ length: 3 }, () => handle(request(), signal));
    await vi.waitFor(() => expect(decrypt).toHaveBeenCalled());
    fail(new Error("KMS unavailable"));
    const results = await Promise.all(running);

    expect(results.map((result) => (result.ok ? "ok" : result.failure.code))).toEqual(
      Array(3).fill("HQ_EXEC_CONNECTION_UNAVAILABLE"),
    );
    expect(decrypt).toHaveBeenCalledTimes(1);
    await handle.close();
  });

  // Two projects must never share a pool, whatever else is cached.
  it("keeps connections for different projects separate", async () => {
    const dependencies = deps();
    const handle = createSemanticExecutionHandler(dependencies as never);
    await handle(request(), signal);

    const other = fakeSql({
      release: {
        project_id: "project-2",
        organization_id: "org-2",
        protocol_name: "globex:analytics",
        activation_revision: REVISION,
        release_identity: "e".repeat(64),
        bundle_identity: "f".repeat(64),
        manifest: null,
        contract: contract(),
      },
    });
    const otherHandler = createSemanticExecutionHandler({ ...dependencies, sql: other } as never);
    await otherHandler(request(), signal);

    expect(dependencies.built).toHaveLength(2);
  });

  it("reports an undecryptable credential as unavailable, not as the caller's fault", async () => {
    const dependencies = deps({
      decryptor: {
        decrypt: vi.fn(async () => {
          throw new Error("KMS AccessDenied for key arn:aws:kms:secret");
        }),
      },
    });
    const handle = createSemanticExecutionHandler(dependencies as never);

    const result = await handle(request(), signal);

    expect(result).toMatchObject({
      failure: {
        category: "executor-unavailable",
        code: "HQ_EXEC_CONNECTION_UNAVAILABLE",
        retryable: true,
      },
    });
    expect(JSON.stringify(result)).not.toContain("AccessDenied");
    expect(JSON.stringify(result)).not.toContain("arn:aws:kms");
  });

  // The lookup runs before anything else, so a refused request costs one query
  // and no KMS call. Asserted because the ordering is the security property,
  // not an optimisation.
  it("resolves state before touching a credential", async () => {
    const sql = fakeSql();
    const dependencies = deps({ sql });
    const handle = createSemanticExecutionHandler(dependencies as never);

    await handle(request(), signal);

    expect(sql.calls).toEqual(["release", "connection"]);
  });

  describe("deployment contract 3 (RFC 0015)", () => {
    const segmented = {
      kind: "dataset",
      dataset: "orders",
      dimensions: ["status"],
      measures: ["revenue"],
      segments: ["paid"],
    };

    function capturing() {
      const operations: unknown[] = [];
      const factory = vi.fn(() => async (input: { operation: unknown }) => {
        operations.push(input.operation);
        return [];
      });
      return { operations, factory };
    }

    it("runs an extension 2 operation against a contract 3 release", async () => {
      const { operations, factory } = capturing();
      const handle = createSemanticExecutionHandler(
        deps({
          sql: fakeSql({ contractVersion: 3 }),
          createPortableSemanticExecutor: factory,
        }) as never,
      );
      const result = await handle(request({ operation: segmented }), signal);
      // It reached execution (the stub's empty result is then refused as output).
      expect(result).not.toMatchObject({ failure: { category: "input-invalid" } });
      expect(operations).toHaveLength(1);
      expect(JSON.stringify(operations[0])).toContain('"paid"');
    });

    it("still runs an extension 1 operation against a contract 3 release", async () => {
      const { operations, factory } = capturing();
      const handle = createSemanticExecutionHandler(
        deps({
          sql: fakeSql({ contractVersion: 3 }),
          createPortableSemanticExecutor: factory,
        }) as never,
      );
      const result = await handle(request(), signal);
      expect(result).not.toMatchObject({ failure: { category: "input-invalid" } });
      expect(operations).toHaveLength(1);
    });

    it("runs calculations, limitBy and other against a contract 2 release", async () => {
      const { operations, factory } = capturing();
      const handle = createSemanticExecutionHandler(
        deps({ createPortableSemanticExecutor: factory }) as never,
      );
      const result = await handle(
        request({
          operation: {
            kind: "dataset",
            dataset: "orders",
            dimensions: ["status"],
            measures: ["revenue"],
            orderBy: [{ field: "revenue", direction: "desc" }],
            calculations: [{ name: "share", share: { measure: "revenue" } }],
            limitBy: { n: 2, by: ["status"] },
          },
        }),
        signal,
      );
      expect(result).not.toMatchObject({ failure: { category: "input-invalid" } });
      expect(operations).toHaveLength(1);
      expect(JSON.stringify(operations[0])).toContain('"limitBy"');
    });

    // The data plane before Core 0.36 (`@hypequery/deployment` 0.15) refused every
    // `relationship.measure` as unknown while the app's catalog listed them: on
    // 2026-12-03 a production executor still on it answered each with
    // `input-invalid`. This holds the executor's Core to running them.
    it("runs a relationship measure at invocation 2", async () => {
      const { operations, factory } = capturing();
      const handle = createSemanticExecutionHandler(
        deps({
          sql: fakeSql({ contractVersion: "related" }),
          createPortableSemanticExecutor: factory,
        }) as never,
      );
      const operation = {
        kind: "dataset",
        dataset: "orders",
        measures: ["customer.customerCount"],
      } as const;
      expect(invocationVersionFor(operation)).toBe(2);
      const result = await handle(request({ operation }), signal);
      expect(result).not.toMatchObject({ failure: { category: "input-invalid" } });
      expect(operations).toHaveLength(1);
      expect(JSON.stringify(operations[0])).toContain('"customer.customerCount"');
    });

    it("refuses a relationship measure the contract can't run, without running it", async () => {
      const { operations, factory } = capturing();
      const handle = createSemanticExecutionHandler(
        deps({
          sql: fakeSql({ contractVersion: "related" }),
          createPortableSemanticExecutor: factory,
        }) as never,
      );
      const result = await handle(
        request({
          operation: { kind: "dataset", dataset: "orders", measures: ["customer.missing"] },
        }),
        signal,
      );
      expect(result).toMatchObject({ ok: false, failure: { category: "input-invalid" } });
      expect(operations).toEqual([]);
    });

    it("runs empty segments and calculations as the extension 1 query they are", async () => {
      const { operations, factory } = capturing();
      const handle = createSemanticExecutionHandler(
        deps({ createPortableSemanticExecutor: factory }) as never,
      );
      for (const empty of [
        { segments: [] },
        { calculations: [] },
        { segments: [], calculations: [] },
      ]) {
        const result = await handle(
          request({
            operation: { kind: "dataset", dataset: "orders", measures: ["revenue"], ...empty },
          }),
          signal,
        );
        // Not refused as a needless invocation 2 (Core's `usesExtension2`).
        expect(result).not.toMatchObject({ failure: { category: "input-invalid" } });
      }
      expect(operations).toHaveLength(3);
      for (const operation of operations) {
        expect(operation).not.toHaveProperty("segments");
        expect(operation).not.toHaveProperty("calculations");
      }
    });

    it("refuses a segment a contract 2 release doesn't declare, without running it", async () => {
      const { operations, factory } = capturing();
      const handle = createSemanticExecutionHandler(
        deps({ createPortableSemanticExecutor: factory }) as never,
      );
      const result = await handle(request({ operation: segmented }), signal);
      expect(result).toMatchObject({ ok: false, failure: { category: "input-invalid" } });
      expect(operations).toEqual([]);
    });

    it("sends the lowest invocation version that can carry the operation", () => {
      expect(invocationVersionFor({ kind: "dataset", dataset: "orders" })).toBe(1);
      expect(invocationVersionFor({ kind: "dataset", dataset: "orders", by: "day" })).toBe(1);
      expect(invocationVersionFor({ kind: "dataset", dataset: "orders", segments: ["paid"] })).toBe(
        2,
      );
      expect(invocationVersionFor({ kind: "dataset", dataset: "orders", by: "hour" })).toBe(2);
      // Empty lists ask for nothing extension 2 has: still invocation 1.
      expect(invocationVersionFor({ kind: "dataset", dataset: "orders", segments: [] })).toBe(1);
      expect(invocationVersionFor({ kind: "dataset", dataset: "orders", calculations: [] })).toBe(
        1,
      );
      expect(
        lowestVersionOperation({
          kind: "dataset",
          dataset: "orders",
          segments: [],
          calculations: [{ name: "share", share: { measure: "revenue" } }],
        }),
      ).toEqual({
        kind: "dataset",
        dataset: "orders",
        calculations: [{ name: "share", share: { measure: "revenue" } }],
      });
      expect(
        invocationVersionFor({
          kind: "dataset",
          dataset: "orders",
          measures: ["revenue"],
          calculations: [{ name: "share", share: { measure: "revenue" } }],
        }),
      ).toBe(2);
    });
  });
});
