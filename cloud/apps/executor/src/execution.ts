import {
  executionDeadlineMs,
  MAX_MAX_QUERY_SECONDS,
  MAX_REQUESTED_TIMEOUT_MS,
  maxExecutionSecondsFor,
  READONLY_QUERY_SETTINGS,
  type CloudSemanticInvocationVersion,
  clickHouseSecretEncryptionContext,
  isCloudEventOperation,
  type CloudExecutionOperation,
  type CloudSemanticExecutionRequest,
  type CloudSemanticExecutionResponse,
  compiledParameter,
  type CloudSemanticCompileResponse,
} from "@hypequery-app/execution-contract";
import { createClickHouseAdapter, createQueryBuilder } from "@hypequery/clickhouse";
import type { createPortableSemanticExecutor } from "@hypequery/datasets";
import {
  createDeploymentSemanticDataPlane,
  DeploymentSemanticInvocationError,
  toProtocolSemanticInvocationFailure,
} from "@hypequery/deployment";
import {
  PROTOCOL_SEMANTIC_FAILURE_MESSAGES,
  validateProtocolSemanticQuery,
} from "@hypequery/protocol";
import type { ProtocolSemanticInvocationFailureCategory } from "@hypequery/protocol";
import {
  createAdmissionController,
  DEFAULT_ADMISSION_LIMITS,
  type AdmissionController,
  type AdmissionRefusalReason,
} from "./admission.js";
import {
  catalogKey,
  connectionKey,
  createCatalogCache,
  createConnectionCache,
  isSupersededConnectionKey,
  type PooledConnection,
} from "./caches.js";
import {
  DEFAULT_QUERY_LIMITS,
  queryLimitFailure,
  definitionFailure,
  valueFailure,
  queryLimitSettings,
  type QueryLimits,
} from "./query-limits.js";
import { writeOperationalLog } from "./operational-logs.js";
import {
  buildPortableExecutors,
  type PortableExecutorFactories,
  type PortableExecutors,
} from "./event-execution.js";
import { parseClickHousePassword, type SecretDecryptor } from "./secrets.js";
import type { ClickHouseNetworkPolicy } from "@hypequery-app/execution-contract/network";
import { BlockedAddressError, createGuardedAgent, type AddressResolver } from "./network-guard.js";
import { dropIdleSockets } from "./clickhouse-retry.js";
import { consoleSecretAudit, type SecretUseEvent } from "./secret-audit.js";
import { probeReadonlyLevel, type ReadonlyLevel, type ReadonlyProbe } from "./readonly-probe.js";
import {
  ActivationNotCallableError,
  ClickHouseNotConfiguredError,
  loadInvocationContext,
  TargetNotFoundError,
  type InvocationContext,
  type SqlClient,
} from "./state.js";
import type { SemanticCompileHandler, SemanticInvocationHandler } from "./service.js";
import {
  correlateClickHouseQueries,
  withClickHouseQueryCorrelation,
} from "./clickhouse-correlation.js";
import { TELEMETRY_ATTRIBUTES, executorInstruments, inSpan } from "./telemetry.js";

export const EXECUTION_DEADLINE_MS = 30_000;

/**
 * The ClickHouse client's socket inactivity timeout, for every pool: past the
 * longest deadline any request can have (a connection's 300 s, or a
 * dashboard's 120 s), so a long query that sends nothing until it finishes
 * is never cut off by the client. The request's own deadline, an abort signal,
 * is what stops it.
 */
export const CLICKHOUSE_REQUEST_TIMEOUT_MS =
  Math.max(MAX_MAX_QUERY_SECONDS * 1_000, MAX_REQUESTED_TIMEOUT_MS) + 5_000;

/**
 * One invocation's deadline and the `max_execution_time` its queries carry.
 *A connection with the default limit and a request that asks for
 * nothing longer keep exactly today's behaviour: the handler's deadline and
 * the pool's own `max_execution_time`, with nothing added per query.
 */
export function invocationTimeBudget(
  maxQuerySeconds: number | null,
  requestedTimeoutMs: number | undefined,
  defaultDeadlineMs: number,
): { readonly deadlineMs: number; readonly maxExecutionSeconds?: number } {
  const deadlineMs = executionDeadlineMs(maxQuerySeconds, requestedTimeoutMs);
  if (deadlineMs <= EXECUTION_DEADLINE_MS) return { deadlineMs: defaultDeadlineMs };
  return { deadlineMs, maxExecutionSeconds: maxExecutionSecondsFor(deadlineMs) };
}
/** Retryable: the instance had no slot within the bounded queue wait. */
export const EXECUTOR_SATURATED_CODE = "HQ_EXEC_SATURATED";
const DEFAULT_MAX_CACHED_CATALOGS = 64;
/** The fixed Core protocol target token every app project uses. */
export const PROTOCOL_TARGET_ENVIRONMENT = "production";

/**
 * The read-only guard on every executor connection; see
 * `READONLY_QUERY_SETTINGS` in the execution contract, shared with the app's own
 * discovery and probe queries. Not sent to a `readonly = 1` user, which refuses
 * any setting that differs from its profile (see `settingsForReadonlyLevel`).
 */
export const EXECUTOR_CLICKHOUSE_SETTINGS = READONLY_QUERY_SETTINGS;

/**
 * The semantic invocation version an operation travels in (RFC 0015's
 * lowest-version rule): 1 whenever it is a valid extension 1 query, and 2 only
 * when it uses an extension 2 feature. Core's data plane refuses an invocation
 * 2 that could have been an invocation 1, so the rule is applied by asking the
 * extension 1 validator rather than restating its feature list here.
 */
export function invocationVersionFor(
  operation: CloudExecutionOperation,
): CloudSemanticInvocationVersion {
  // AN-V3: RFC 0027 funnels and retention exist only in invocation 1.
  if (isCloudEventOperation(operation)) return 1;
  try {
    validateProtocolSemanticQuery(lowestVersionOperation(operation));
    return 1;
  } catch {
    return 2;
  }
}

/**
 * The operation without extension 2 fields that ask for nothing: an empty
 * `segments` or `calculations` list. Extension 1's closed key list refuses
 * them, which would pick invocation 2, while Core's invocation 2 validator
 * (`usesExtension2`) counts only non-empty ones and refuses it as needless.
 * Dropping them is what they mean, and keeps both checks in agreement.
 */
export function lowestVersionOperation(
  operation: CloudExecutionOperation,
): CloudExecutionOperation {
  if (isCloudEventOperation(operation)) return operation;
  const empty = (value: unknown) => Array.isArray(value) && value.length === 0;
  if (!empty(operation.segments) && !empty(operation.calculations)) return operation;
  const { segments, calculations, ...rest } = operation;
  return {
    ...rest,
    ...(segments && !empty(segments) ? { segments } : {}),
    ...(calculations && !empty(calculations) ? { calculations } : {}),
  } as CloudExecutionOperation;
}

function failure(
  category: ProtocolSemanticInvocationFailureCategory,
  code: string,
  retryable = false,
): CloudSemanticExecutionResponse {
  return Object.freeze({
    ok: false as const,
    failure: Object.freeze({
      kind: "hypequery-semantic-invocation-failure" as const,
      version: 1 as const,
      category,
      code,
      message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES[category],
      retryable,
      relist: false,
    }),
  });
}

type QueryBuilder = ReturnType<typeof createQueryBuilder>;

interface Pooled extends PooledConnection {
  readonly queryBuilder: QueryBuilder;
}

export interface ExecutionDependencies {
  readonly sql: SqlClient;
  readonly decryptor: SecretDecryptor;
  readonly maxCachedConnections?: number;
  readonly maxCachedCatalogs?: number;
  readonly deadlineMs?: number;
  /** Per-instance concurrency slots. Defaults to `DEFAULT_ADMISSION_LIMITS`. */
  readonly admission?: AdmissionController;
  readonly onAdmissionRefused?: (event: AdmissionRefusedEvent) => void;
  /**
   * Open sockets per ClickHouse pool. Admission already bounds concurrent
   * executions per project, so this matches it: admitted work cannot
   * exhaust sockets, and a pool never holds idle capacity admission can't use.
   */
  readonly maxOpenConnectionsPerPool?: number;
  /**
   * Development only: connect to private and loopback ClickHouse hosts.
   * Production refuses it (see `configuration.ts`).
   */
  readonly allowPrivateClickHouse?: boolean;
  /** A self-hosted operator's allowlists (decision 0034 §7); public addresses only when absent. */
  readonly networkPolicy?: ClickHouseNetworkPolicy;
  /** Injected in tests so DNS answers can be controlled. */
  readonly resolveAddresses?: AddressResolver;
  /** Per-query ClickHouse limits. Defaults to `DEFAULT_QUERY_LIMITS`. */
  readonly queryLimits?: QueryLimits;
  /** Reads the user's `readonly` level before a pool is built. Injected in tests. */
  readonly probeReadonlyLevel?: ReadonlyProbe;
  /**
   * Every decrypt is recorded (decision 0021): whose secret, for which request,
   * never the value. Once per credential generation, since pools are reused
   * and concurrent misses share one build.
   */
  readonly auditSecretUse?: (event: SecretUseEvent) => void;
  /** Injected in tests so no real socket is opened. */
  readonly createQueryBuilder?: typeof createQueryBuilder;
  /**
   * Builds the ClickHouse adapter the query builder sends through, wrapped so
   * every query carries the invocation's query id. Injected in tests.
   */
  readonly createClickHouseAdapter?: typeof createClickHouseAdapter;
  /** Injected in tests so catalog construction can be observed directly. */
  readonly createPortableSemanticExecutor?: typeof createPortableSemanticExecutor;
  /** AN-V3: injected in tests so funnels and retention run without ClickHouse. */
  readonly createPortableEventExecutor?: PortableExecutorFactories["createPortableEventExecutor"];
}

/**
 * Emitted once per refusal. Organisation and project are the app's own row
 * identifiers, never a customer tenant id, so refusals can be counted per
 * organisation without the log becoming a place tenant data is retained.
 */
export interface AdmissionRefusedEvent {
  readonly event: "executor_admission_refused";
  readonly requestId: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly reason: AdmissionRefusalReason;
  readonly waitedMs: number;
  readonly inFlight: number;
  readonly queued: number;
}

const consoleAdmissionRefused = (event: AdmissionRefusedEvent) =>
  writeOperationalLog("warn", "Executor admission refused.", event);

/**
 * What a pool sends, given the user's `readonly` level.
 *
 * `readonly = 1` refuses every per-query setting that differs from the user's
 * profile, so such a pool sends none: cancellation, the resource limits, and
 * 64-bit precision then hold only where the profile sets them. The app's setup
 * warns with exactly which are missing, without blocking the save.
 * `integerJsonEncoding: 'server-default'` stops the
 * query builder adding its own precision setting.
 */
export function settingsForReadonlyLevel(
  level: ReadonlyLevel,
  limitSettings: ReturnType<typeof queryLimitSettings>,
) {
  if (level === 1) {
    return { clickhouse_settings: {}, integerJsonEncoding: "server-default" as const };
  }
  return { clickhouse_settings: { ...EXECUTOR_CLICKHOUSE_SETTINGS, ...limitSettings } };
}

/**
 * A socket refused by the network guard mid-query (the host's DNS changed after
 * the pool was built) is the customer's configuration, reported closed.
 */
function blockedAddressFailure(error: unknown) {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (current instanceof BlockedAddressError) {
      return Object.assign(new Error("The ClickHouse host is not reachable from hypequery."), {
        hypequerySemanticFailure: true as const,
        category: "configuration-invalid" as const,
        code: current.code,
        retryable: false,
        relist: false,
      });
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * A query ClickHouse stopped for exceeding a resource limit becomes the closed
 * `budget-exceeded` failure, and one the network guard refused becomes
 * `configuration-invalid`; anything else is rethrown unchanged.
 */
function claimQueryLimitFailures<A extends unknown[], R>(
  execute: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return async (...args) => {
    try {
      return await execute(...args);
    } catch (error) {
      throw (
        queryLimitFailure(error) ??
        blockedAddressFailure(error) ??
        valueFailure(error) ??
        definitionFailure(error) ??
        error
      );
    }
  };
}

export type SemanticExecutionHandler = SemanticInvocationHandler & {
  readonly compile: SemanticCompileHandler;
  close(): Promise<void>;
};

/** What a handler is asked for: rows, or the SQL that would produce them. */
type Mode = "execute" | "compile";
type Served = CloudSemanticExecutionResponse | CloudSemanticCompileResponse;

/**
 * Builds the handler the HTTP service delegates to.
 *
 * The order here is the enforcement sequence decision 0002 requires, and it is
 * deliberately front-loaded: the target and the pin are resolved before a
 * credential is decrypted, and the credential before a connection is opened. A
 * request refused for a stale activation should never have caused a KMS call.
 */
/**
 * The tenant the data plane scopes this request to: the customer the gateway
 * resolved, or every customer for a member's read in the app (decision 0022). The
 * envelope validator has already refused "all" from anything but the member
 * path or alongside a customer's tenant or constraints; this repeats the check
 * rather than trusting that it ran. A member's own field visibility may come
 * with it: the datasets limited to groups they aren't in. `@hypequery/datasets`
 * then applies no tenant filter and matches joins on the tenant keys.
 */
export function executionTenant(request: CloudSemanticExecutionRequest) {
  if (request.customers !== "all") return request.tenantId;
  if (
    request.caller !== "member" ||
    request.tenantId !== undefined ||
    request.constraints !== undefined
  )
    throw new Error("Every customer is only for a member's request.");
  return { scope: "all" } as const;
}

export function createSemanticExecutionHandler(
  dependencies: ExecutionDependencies,
): SemanticExecutionHandler {
  const connections = createConnectionCache<Pooled>(dependencies.maxCachedConnections ?? 32);
  const catalogs = createCatalogCache<{ pooled: Pooled; executor: PortableExecutors }>(
    dependencies.maxCachedCatalogs ?? DEFAULT_MAX_CACHED_CATALOGS,
  );
  const deadlineMs = dependencies.deadlineMs ?? EXECUTION_DEADLINE_MS;
  const admission = dependencies.admission ?? createAdmissionController(DEFAULT_ADMISSION_LIMITS);
  const onAdmissionRefused = dependencies.onAdmissionRefused ?? consoleAdmissionRefused;
  const limitSettings = queryLimitSettings(dependencies.queryLimits ?? DEFAULT_QUERY_LIMITS);
  const maxOpenConnections =
    dependencies.maxOpenConnectionsPerPool ?? DEFAULT_ADMISSION_LIMITS.maxConcurrentPerProject;
  const readonlyLevelOf = dependencies.probeReadonlyLevel ?? probeReadonlyLevel;
  const auditSecretUse = dependencies.auditSecretUse ?? consoleSecretAudit;
  const buildQueryBuilder = dependencies.createQueryBuilder ?? createQueryBuilder;
  const buildAdapter = dependencies.createClickHouseAdapter ?? createClickHouseAdapter;

  /** The pool's identity: project, credential generation, and the connection it serves. */
  function identityOf(context: InvocationContext) {
    return {
      projectId: context.projectId,
      secretId: context.connection.secretId,
      secretUpdatedAt: context.connection.secretUpdatedAt,
      host: context.connection.host,
      database: context.connection.database,
      username: context.connection.username,
    };
  }

  /**
   * Pools being built, by key: concurrent misses on one key wait for the
   * first one's build instead of each decrypting, so a cold burst costs one
   * KMS call and one audit event per credential generation.
   */
  const building = new Map<string, Promise<unknown>>();

  async function connectionFor(context: InvocationContext, requestId: string) {
    // Validate before reuse too: malformed owner metadata must not borrow an
    // already decrypted pool with the same secret generation.
    // Bound to the owner, never the secret's own ID: the project's context,
    // or a migrated secret's legacy environment only when that environment
    // became this project. A secret re-pointed from another project fails.
    const secretContext = clickHouseSecretEncryptionContext(
      context.organizationId,
      {
        projectId: context.projectId,
        legacyBindingId: context.connection.legacyEnvironmentId,
      },
      context.connection.encryptionContext,
    );
    const key = connectionKey(identityOf(context));
    const cached = connections.acquire(key);
    if (cached) return cached;

    const pending = building.get(key);
    if (pending) {
      // Its failure is this request's too: the same credential, the same KMS.
      await pending;
      const built = connections.acquire(key);
      if (built) return built;
      // Already superseded or evicted again: build this request's own.
    }
    const build = buildConnection(context, requestId, secretContext, key);
    building.set(key, build);
    try {
      return await build;
    } finally {
      if (building.get(key) === build) building.delete(key);
    }
  }

  async function buildConnection(
    context: InvocationContext,
    requestId: string,
    secretContext: string,
    key: string,
  ) {
    // Before the KMS call: a host that may not be reached should cost nothing.
    const agent = dependencies.allowPrivateClickHouse
      ? undefined
      : createGuardedAgent(
          context.connection.host,
          maxOpenConnections,
          dependencies.resolveAddresses,
          dependencies.networkPolicy,
        );

    auditSecretUse({
      event: "executor_secret_decrypted",
      requestId,
      organizationId: context.organizationId,
      projectId: context.projectId,
      secretId: context.connection.secretId,
      reason: "invocation",
    });
    const plaintext = await dependencies.decryptor.decrypt(
      context.connection.secret,
      secretContext,
    );
    // Another invocation can populate this key while decryption is pending.
    const afterDecrypt = connections.acquire(key);
    if (afterDecrypt) return afterDecrypt;
    const password = parseClickHousePassword(plaintext);
    let readonlyLevel: ReadonlyLevel;
    try {
      readonlyLevel = await readonlyLevelOf({
        host: context.connection.host,
        database: context.connection.database,
        username: context.connection.username,
        password,
        ...(agent ? { agent } : {}),
      });
    } catch (error) {
      agent?.destroy();
      throw error;
    }
    const afterProbe = connections.acquire(key);
    if (afterProbe) {
      agent?.destroy();
      return afterProbe;
    }
    const connectionConfig = {
      url: context.connection.host,
      database: context.connection.database,
      username: context.connection.username,
      password,
      max_open_connections: maxOpenConnections,
      request_timeout: CLICKHOUSE_REQUEST_TIMEOUT_MS,
      ...settingsForReadonlyLevel(readonlyLevel, limitSettings),
      ...(agent ? { http_agent: agent } : {}),
    };
    const queryBuilder = buildQueryBuilder({
      ...connectionConfig,
      adapter: correlateClickHouseQueries(buildAdapter(connectionConfig), {
        // A readonly = 1 user refuses any setting that differs from its profile.
        acceptsSettings: readonlyLevel !== 1,
        // A retry then opens a fresh socket instead of another idle one.
        ...(agent ? { freshConnection: () => dropIdleSockets(agent) } : {}),
      }),
    });
    const pooled: Pooled = Object.freeze({
      queryBuilder,
      close: async () => {
        await queryBuilder.close?.();
        agent?.destroy();
      },
    });
    // Rotation: the previous generation's pool is retired now, so it drains
    // and closes instead of holding sockets on the old credential.
    return connections.insertAndAcquire(key, pooled, (other) =>
      isSupersededConnectionKey(other, identityOf(context)),
    );
  }

  function executorFor(context: InvocationContext, pooled: Pooled): PortableExecutors {
    const key = catalogKey({
      releaseIdentity: context.releaseIdentity,
      connectionKey: connectionKey(identityOf(context)),
    });
    const cached = catalogs.get(key);
    if (cached?.pooled === pooled) return cached.executor;

    // A connection can be evicted before its catalog. Rebuilding a pool with
    // the same credentials must not revive an executor bound to the closed pool.
    // AN-V3: the dataset executor and the event executor share the pool and release.
    const executor = buildPortableExecutors(
      { queryBuilder: pooled.queryBuilder },
      {
        createPortableSemanticExecutor: dependencies.createPortableSemanticExecutor,
        createPortableEventExecutor: dependencies.createPortableEventExecutor,
      },
    );
    catalogs.set(key, { pooled, executor });
    return executor;
  }

  /**
   * One request, whether it runs (`execute`) or only compiles: both resolve the
   * target, take an admission slot and a pooled connection, and go through the
   * same data plane, so a compilation is refused wherever an execution would be.
   */
  async function serve(
    mode: Mode,
    request: CloudSemanticExecutionRequest,
    signal: AbortSignal,
  ): Promise<Served> {
    let context: InvocationContext;
    try {
      context = await inSpan("executor.resolve_target", {}, () =>
        loadInvocationContext(dependencies.sql, {
          target: request.target,
          activationRevision: request.activationRevision,
          ...(request.draftId === undefined ? {} : { draftId: request.draftId }),
        }),
      );
    } catch (error) {
      if (error instanceof ActivationNotCallableError) {
        return failure("stale-activation", error.code);
      }
      if (error instanceof TargetNotFoundError) {
        return failure("not-found", error.code);
      }
      if (error instanceof ClickHouseNotConfiguredError) {
        return failure("configuration-invalid", error.code);
      }
      throw error;
    }

    // After the target resolves, because the organisation is only known from
    // the app's state; before the credential is decrypted, because a request that
    // will be refused for capacity should cost neither a KMS call nor a socket.
    const admitted = await inSpan(
      "executor.admission",
      {
        [TELEMETRY_ATTRIBUTES.organizationId]: context.organizationId,
        [TELEMETRY_ATTRIBUTES.projectId]: context.projectId,
      },
      async (span) => {
        const result = await admission.acquire(
          { organizationId: context.organizationId, projectId: context.projectId },
          signal,
        );
        const outcome = result.admitted ? "admitted" : result.reason;
        span.setAttributes({
          [TELEMETRY_ATTRIBUTES.outcome]: outcome,
          [TELEMETRY_ATTRIBUTES.admissionWaitMs]: result.waitedMs,
        });
        const instruments = executorInstruments();
        instruments.admissionWait.record(result.waitedMs / 1_000, {
          [TELEMETRY_ATTRIBUTES.outcome]: outcome,
        });
        if (!result.admitted && result.reason !== "cancelled") {
          instruments.admissionRefusals.add(1, {
            [TELEMETRY_ATTRIBUTES.admissionReason]: result.reason,
          });
        }
        return result;
      },
    );
    if (!admitted.admitted) {
      if (admitted.reason === "cancelled") {
        return failure("cancelled", "HQ_EXEC_CLIENT_DISCONNECTED");
      }
      onAdmissionRefused({
        event: "executor_admission_refused",
        requestId: request.requestId,
        organizationId: context.organizationId,
        projectId: context.projectId,
        reason: admitted.reason,
        waitedMs: admitted.waitedMs,
        ...admission.snapshot(),
      });
      return failure("executor-unavailable", EXECUTOR_SATURATED_CODE, true);
    }

    // The connection's maximum query time, or a dashboard's longer request.
    const budget = invocationTimeBudget(
      context.connection.maxQuerySeconds,
      request.timeoutMs,
      deadlineMs,
    );
    try {
      return await withClickHouseQueryCorrelation(
        request.requestId,
        () => executeAdmitted(mode, request, context, signal, budget.deadlineMs),
        {
          deadlineAt: Date.now() + budget.deadlineMs,
          ...(budget.maxExecutionSeconds === undefined
            ? {}
            : { maxExecutionSeconds: budget.maxExecutionSeconds }),
        },
      );
    } finally {
      admitted.release();
    }
  }

  async function executeAdmitted(
    mode: Mode,
    request: CloudSemanticExecutionRequest,
    context: InvocationContext,
    signal: AbortSignal,
    invocationDeadlineMs: number,
  ): Promise<Served> {
    let acquired: Awaited<ReturnType<typeof connectionFor>>;
    try {
      acquired = await inSpan("executor.connection", {}, () =>
        connectionFor(context, request.requestId),
      );
    } catch (error) {
      if (error instanceof BlockedAddressError) {
        // The customer's configuration, not a transient fault: retrying cannot help.
        return failure("configuration-invalid", error.code);
      }
      // A KMS refusal and an unreachable database are both "we cannot run this
      // right now"; neither is the caller's fault and neither should return a
      // provider message.
      return failure("executor-unavailable", "HQ_EXEC_CONNECTION_UNAVAILABLE", true);
    }

    try {
      const executor = executorFor(context, acquired.connection);
      // The data plane hands its checked, scoped input to `execute`; to
      // compile, that slot plans the statement and answers no rows, so the
      // SQL shown is the one an execution of this request would send.
      let compiled: ReturnType<PortableExecutors["compile"]> | undefined;
      const compile: PortableExecutors["execute"] = async (input) => {
        compiled = executor.compile(input);
        return {
          kind: "hypequery-semantic-invocation-result",
          version: 1,
          activationRevision: input.activationRevision,
          data: [],
          meta: { rowCount: 0 },
        };
      };
      const dataPlane = createDeploymentSemanticDataPlane({
        deployment: context.deployment,
        activationRevision: request.activationRevision,
        // Already authenticated by the gateway and re-validated by the envelope.
        // Returned unchanged so there is one authentication in the request rather
        // than two answers to the same question — but the data plane still
        // applies roles, scopes, and tenancy to it, which is the recheck decision
        // 0008 requires at the worker.
        authenticate: async () => request.principal,
        // Never a query argument. The gateway resolved it from a validated header
        // and it crossed on the authenticated internal channel.
        resolveTenant: async () => executionTenant(request),
        // An embed token's permission set and enforced filters (RFC 0019),
        // resolved by the gateway and carried in the envelope like the tenant.
        // The data plane refuses hidden fields as unknown ones and ANDs the
        // constraints onto the caller's filters.
        resolveFieldVisibility: async () => request.fieldVisibility,
        resolveConstraints: async () => request.constraints,
        execute: claimQueryLimitFailures(mode === "compile" ? compile : executor.execute),
        // AN-V3: funnels and retention, in Core's own slot (RFC 0027).
        executeEventOperation: claimQueryLimitFailures(executor.executeEventOperation),
        limits: { deadlineMs: invocationDeadlineMs },
      });
      // Compile, plan and execute: the planner runs inside the data plane, so
      // this span less its `clickhouse.query` children is planning time.
      const operation = lowestVersionOperation(request.operation);
      const result = await inSpan("executor.semantic_query", {}, () =>
        dataPlane.invoke({
          invocation: {
            kind: "hypequery-semantic-invocation",
            // Invocation 2 carries an extension 2 operation (RFC 0015), on
            // either contract version: Core's data plane checks the operation
            // against the dataset, so a contract 2 release refuses a segment
            // it doesn't declare like any unknown name.
            version: invocationVersionFor(operation),
            // Core's protocol still names a target environment; every app
            // project serves under the one fixed token. Built from the app's state,
            // never from the request.
            target: { project: context.protocolName, environment: PROTOCOL_TARGET_ENVIRONMENT },
            activationRevision: request.activationRevision,
            operation,
          },
          ...(signal ? { signal } : {}),
        }),
      );
      if (mode === "compile") {
        if (!compiled) throw new Error("The data plane answered without compiling.");
        return Object.freeze({
          ok: true as const,
          compilation: Object.freeze({
            sql: compiled.sql,
            parameters: compiled.parameters.map(compiledParameter),
            activationRevision: compiled.activationRevision,
            preflight: compiled.preflightStatements.map((statement) => ({
              sql: statement.sql,
              parameters: statement.parameters.map(compiledParameter),
            })),
          }),
        });
      }
      return Object.freeze({ ok: true as const, result });
    } catch (error) {
      if (error instanceof DeploymentSemanticInvocationError) {
        // The data plane's own closed failure, forwarded rather than
        // paraphrased: it is already free of SQL, parameters, and provider
        // exceptions, and re-describing it here could only make it leakier.
        return Object.freeze({
          ok: false as const,
          failure: toProtocolSemanticInvocationFailure(error, request.activationRevision),
        });
      }
      throw error;
    } finally {
      acquired.release();
    }
  }

  // Each mode answers only its own success shape; failures are shared.
  const handle: SemanticInvocationHandler = (request, signal) =>
    serve("execute", request, signal) as Promise<CloudSemanticExecutionResponse>;
  const compile: SemanticCompileHandler = (request, signal) =>
    serve("compile", request, signal) as Promise<CloudSemanticCompileResponse>;
  return Object.assign(handle, {
    compile,
    async close(): Promise<void> {
      catalogs.clear();
      await connections.closeAll();
    },
  });
}
