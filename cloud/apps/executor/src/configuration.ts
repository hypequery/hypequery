import { gcpCryptoKeyName } from "@hypequery-app/execution-contract/gcp-kms";
import { sealingPrivateKeys } from "@hypequery-app/execution-contract/local-sealing";
import {
  clickHouseNetworkPolicy,
  type ClickHouseNetworkPolicy,
} from "@hypequery-app/execution-contract/network";
import { DEFAULT_ADMISSION_LIMITS, type AdmissionLimits } from "./admission.js";
import { DEFAULT_QUERY_LIMITS, type QueryLimits } from "./query-limits.js";
import { SEALING_PRIVATE_KEYS, secretStoreOf } from "./secrets.js";

function required(environment: NodeJS.ProcessEnv, name: string): string {
  const value = environment[name];
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function port(value: string | undefined): number {
  const parsed = Number(value ?? "8080");
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new Error("PORT is invalid.");
  }
  return parsed;
}

/**
 * The internal service credential.
 *
 * Decision 0008 permits a static shared secret for the first deploy provided it
 * is held in the platform secret manager, independently rotatable, and compared
 * in constant time. It says nothing about length, so this does: a short or
 * whitespace-bearing token is almost always a placeholder that was never
 * replaced, and refusing it at startup is cheaper than discovering it in
 * production.
 */
function serviceToken(environment: NodeJS.ProcessEnv): string {
  const token = required(environment, "HYPEQUERY_EXECUTOR_TOKEN");
  if (token.length < 32 || token.length > 4_096 || /[\s\x00-\x1f\x7f]/.test(token)) {
    throw new Error("HYPEQUERY_EXECUTOR_TOKEN is invalid.");
  }
  return token;
}

function limit(
  environment: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  { min = 1, max = 10_000 }: { readonly min?: number; readonly max?: number } = {},
): number {
  const raw = environment[name]?.trim();
  const parsed = raw ? Number(raw) : fallback;
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} is invalid.`);
  }
  return parsed;
}

/**
 * Per-instance admission limits. Decision 0010 keeps these as the
 * beta safety ceiling until load tests establish throughput.
 */
function admissionLimits(environment: NodeJS.ProcessEnv): AdmissionLimits {
  // Renamed with the project split. Ignoring it would silently drop an operator's limit
  // back to the default, so it is refused like any other invalid value.
  if (environment.HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_ENVIRONMENT?.trim()) {
    throw new Error(
      "HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_ENVIRONMENT was renamed: set HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_PROJECT instead.",
    );
  }
  const maxConcurrent = limit(
    environment,
    "HYPEQUERY_EXECUTOR_MAX_CONCURRENT",
    DEFAULT_ADMISSION_LIMITS.maxConcurrent,
  );
  const maxConcurrentPerOrganization = limit(
    environment,
    "HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_ORGANIZATION",
    DEFAULT_ADMISSION_LIMITS.maxConcurrentPerOrganization,
  );
  const maxConcurrentPerProject = limit(
    environment,
    "HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_PROJECT",
    DEFAULT_ADMISSION_LIMITS.maxConcurrentPerProject,
  );
  if (maxConcurrentPerProject > maxConcurrentPerOrganization) {
    throw new Error(
      "HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_PROJECT must not exceed the per-organisation limit.",
    );
  }
  if (maxConcurrentPerOrganization > maxConcurrent) {
    throw new Error(
      "HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_ORGANIZATION must not exceed HYPEQUERY_EXECUTOR_MAX_CONCURRENT.",
    );
  }
  const maxQueued = limit(
    environment,
    "HYPEQUERY_EXECUTOR_MAX_QUEUED",
    DEFAULT_ADMISSION_LIMITS.maxQueued,
    { min: 0 },
  );
  return Object.freeze({
    maxConcurrent,
    maxConcurrentPerOrganization,
    maxConcurrentPerProject,
    maxQueued,
    // An organisation may queue as many requests as it may run. More than that
    // and one saturated organisation fills the queue for everyone else.
    maxQueuedPerOrganization: Math.min(maxQueued, maxConcurrentPerOrganization),
    maxQueueWaitMs: limit(
      environment,
      "HYPEQUERY_EXECUTOR_MAX_QUEUE_WAIT_MS",
      DEFAULT_ADMISSION_LIMITS.maxQueueWaitMs,
      {
        min: 0,
        max: 10_000,
      },
    ),
  });
}

/**
 * Per-query ClickHouse limits. Safety limits, not plan quotas. The app's
 * recommended ClickHouse profile caps each at its default with `MAX`, so raising
 * one here fails every query from users on that profile (code 452).
 */
function queryLimits(environment: NodeJS.ProcessEnv): QueryLimits {
  const d = DEFAULT_QUERY_LIMITS;
  return Object.freeze({
    // Below the 30s execution deadline, so ClickHouse stops the query first.
    maxExecutionSeconds: limit(
      environment,
      "HYPEQUERY_EXECUTOR_QUERY_MAX_EXECUTION_SECONDS",
      d.maxExecutionSeconds,
      { max: 29 },
    ),
    maxThreads: limit(environment, "HYPEQUERY_EXECUTOR_QUERY_MAX_THREADS", d.maxThreads, {
      max: 256,
    }),
    maxMemoryBytes: limit(
      environment,
      "HYPEQUERY_EXECUTOR_QUERY_MAX_MEMORY_BYTES",
      d.maxMemoryBytes,
      { min: 16 * 1024 ** 2, max: 256 * 1024 ** 3 },
    ),
    // At least the protocol's 10,000-row maximum plus a pagination probe.
    maxResultRows: limit(environment, "HYPEQUERY_EXECUTOR_QUERY_MAX_RESULT_ROWS", d.maxResultRows, {
      min: 10_001,
      max: 10_000_000,
    }),
    maxResultBytes: limit(
      environment,
      "HYPEQUERY_EXECUTOR_QUERY_MAX_RESULT_BYTES",
      d.maxResultBytes,
      { min: 1024 ** 2, max: 16 * 1024 ** 3 },
    ),
  });
}

/**
 * The executor's Postgres pool.
 *
 * Each task holds at most `max` connections, so the pool-wide total is
 * `max` times the task count. Both timeouts are client-side: node-postgres
 * would otherwise wait forever for a connection while Postgres is unreachable,
 * and a server-side `statement_timeout` sent as a startup parameter is not
 * something Neon's pooled endpoint is documented to accept. Set that one on
 * the role instead (`ALTER ROLE … SET statement_timeout`).
 */
export interface DatabasePoolSettings {
  readonly max: number;
  readonly connectionTimeoutMs: number;
  readonly queryTimeoutMs: number;
}

export const DEFAULT_DATABASE_POOL: DatabasePoolSettings = Object.freeze({
  max: 10,
  // Covers a Neon compute waking from suspend; production should not suspend.
  connectionTimeoutMs: 5_000,
  // Below the 30 s execution deadline, so a stuck lookup fails the request
  // while there is still time to answer it.
  queryTimeoutMs: 10_000,
});

function databasePool(environment: NodeJS.ProcessEnv): DatabasePoolSettings {
  const d = DEFAULT_DATABASE_POOL;
  return Object.freeze({
    max: limit(environment, "EXECUTOR_DATABASE_POOL_MAX", d.max, { max: 100 }),
    connectionTimeoutMs: limit(
      environment,
      "EXECUTOR_DATABASE_CONNECT_TIMEOUT_MS",
      d.connectionTimeoutMs,
      { min: 100, max: 30_000 },
    ),
    queryTimeoutMs: limit(environment, "EXECUTOR_DATABASE_QUERY_TIMEOUT_MS", d.queryTimeoutMs, {
      min: 100,
      max: 30_000,
    }),
  });
}

/**
 * Lets a development executor reach a ClickHouse on localhost or a private
 * network. Production refuses it: there, the network guard is what keeps a
 * customer's hostname from pointing the executor at its own VPC. A
 * self-hosted production instance lists its private hosts instead
 * (`HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS`, `HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES`),
 * which keeps the guard on for everything else.
 */
function allowPrivateClickHouse(environment: NodeJS.ProcessEnv): boolean {
  const allowed = environment.HYPEQUERY_EXECUTOR_ALLOW_PRIVATE_CLICKHOUSE?.trim() === "true";
  if (allowed && environment.NODE_ENV === "production") {
    throw new Error("HYPEQUERY_EXECUTOR_ALLOW_PRIVATE_CLICKHOUSE cannot be enabled in production.");
  }
  return allowed;
}

export interface ExecutorConfiguration {
  readonly host: string;
  readonly port: number;
  readonly token: string;
  readonly shutdownGraceMs: number;
  /**
   * The executor's **own** Postgres role, not the app's.
   *
   * Decision 0008 asks for permissions narrowed to the rows this service reads.
   * A separate variable is what makes that possible to enforce: pointing it at
   * `DATABASE_URL` would work and would silently hand the worker write access
   * to accounts, memberships, and billing.
   *
   * The role needs `SELECT` on exactly `project`, `deployment_activation`,
   * `deployment_release`, `deployment_bundle`, `deployment_draft`,
   * `clickhouse_connection`, `encrypted_secret` and
   * `legacy_environment_binding` (`EXECUTOR_TABLES` in state.ts; readiness
   * probes each). Nothing else, and no `INSERT`, `UPDATE` or `DELETE` anywhere.
   */
  readonly databaseUrl: string;
  readonly databasePool: DatabasePoolSettings;
  readonly awsRegion?: string;
  readonly admission: AdmissionLimits;
  readonly queryLimits: QueryLimits;
  /** Development only; refused in production. */
  readonly allowPrivateClickHouse: boolean;
  /**
   * Which addresses a ClickHouse connection may reach: public ones, plus the
   * private hosts and ranges a self-hosted operator lists (decision 0034 §7).
   */
  readonly networkPolicy: ClickHouseNetworkPolicy;
}

export function executorConfiguration(environment: NodeJS.ProcessEnv): ExecutorConfiguration {
  const grace = Number(environment.HYPEQUERY_EXECUTOR_SHUTDOWN_GRACE_MS ?? "15000");
  if (!Number.isSafeInteger(grace) || grace < 0 || grace > 120_000) {
    throw new Error("HYPEQUERY_EXECUTOR_SHUTDOWN_GRACE_MS is invalid.");
  }
  const databaseUrl = required(environment, "EXECUTOR_DATABASE_URL");
  if (databaseUrl === environment.DATABASE_URL?.trim()) {
    throw new Error(
      "EXECUTOR_DATABASE_URL must not be web's DATABASE_URL: the executor needs a read-only role scoped to deployment and secret rows.",
    );
  }

  if (environment.NODE_ENV === "production") {
    // The variable is what selects the KMS decryptor (secrets.ts). Checking it
    // here, before the Postgres pool or listener exist, turns a deployment that
    // forgot to pass the key into one that never passes /readyz, instead of
    // one that serves health checks and then fails every query.
    const store = secretStoreOf(environment);
    if (store === "gcp-kms") {
      // Google Cloud KMS (decision 0027): validated here for the same reason.
      gcpCryptoKeyName(environment.GCP_KMS_CREDENTIALS_KEY, "GCP_KMS_CREDENTIALS_KEY");
    } else if (store === "local-sealing") {
      // A self-hosted instance without a KMS (decision 0034 §6).
      sealingPrivateKeys(environment[SEALING_PRIVATE_KEYS], SEALING_PRIVATE_KEYS);
    } else {
      if (!environment.AWS_REGION?.trim()) throw new Error("AWS_REGION is required in production.");
      if (!environment.CLICKHOUSE_KMS_KEY_ID?.trim()) {
        throw new Error("CLICKHOUSE_KMS_KEY_ID is required in production.");
      }
    }
  }

  return Object.freeze({
    // Loopback by default. A worker that binds every interface the moment it
    // starts is one misconfigured network away from being a public endpoint,
    // and decision 0008 requires this one never to be reachable by a customer.
    host: environment.HOST ?? "127.0.0.1",
    port: port(environment.PORT),
    token: serviceToken(environment),
    shutdownGraceMs: grace,
    databaseUrl,
    databasePool: databasePool(environment),
    admission: admissionLimits(environment),
    queryLimits: queryLimits(environment),
    allowPrivateClickHouse: allowPrivateClickHouse(environment),
    // Parsed here so a malformed allowlist stops the process before it serves.
    networkPolicy: clickHouseNetworkPolicy(environment),
    ...(environment.AWS_REGION?.trim() ? { awsRegion: environment.AWS_REGION.trim() } : {}),
  });
}
