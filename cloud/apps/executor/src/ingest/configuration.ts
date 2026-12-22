/**
 * Decision 0023 §4: the ingest worker's configuration.
 *
 * - `INGEST_DATABASE_URL`: the worker's own Postgres role, which can lease and
 *   update `csv_upload` and `upload_store` only. In production it must differ
 *   from `DATABASE_URL` and `EXECUTOR_DATABASE_URL`; local development may use
 *   the web tier's URL.
 * - `UPLOAD_STORE_ADMIN_CREDENTIALS`: JSON keyed by `upload_store.id`, each
 *   `{url, username, password}` (Secrets Manager in production). Never logged.
 * - `UPLOAD_S3_BUCKET`, `UPLOAD_S3_REGION` (or `AWS_REGION`): where browsers
 *   upload. The worker reads with its task role.
 * - `UPLOAD_S3_ROLE_ARN`: the role ClickHouse assumes to read the bucket
 *   (`extra_credentials(role_arn = …)`). Required in production.
 * - Or, on Google Cloud, `UPLOAD_GCS_BUCKET` instead of every `UPLOAD_S3_*`:
 *   the worker reads with its service account, and ClickHouse reads a V4
 *   signed URL valid for `UPLOAD_GCS_SIGNED_URL_SECONDS` (default an hour).
 * - `INGEST_EXIT_WHEN_IDLE_MS`: exit after this long with no job (a Cloud Run
 *   job); unset, the worker runs until stopped (an ECS service).
 * - `INGEST_MAX_RUNTIME_MS`: stop leasing after this long and drain, so a busy
 *   run ends inside the job's task timeout. Cloud Run jobs only.
 * - Local development only, refused in production: `UPLOAD_S3_ENDPOINT`,
 *   `UPLOAD_S3_ACCESS_KEY_ID`, `UPLOAD_S3_SECRET_ACCESS_KEY` and
 *   `UPLOAD_S3_CLICKHOUSE_ENDPOINT` (the endpoint as ClickHouse reaches it,
 *   for example `http://s3:9000` inside docker).
 */

import { isGcsBucketName } from "@hypequery-app/execution-contract/gcs";

export interface StoreAdminCredential {
  readonly url: string;
  readonly username: string;
  readonly password: string;
}

export interface IngestS3Configuration {
  readonly bucket: string;
  readonly region: string;
  /** The worker's endpoint; absent for AWS. */
  readonly endpoint?: string;
  /** ClickHouse's endpoint for the same bucket; defaults to `endpoint`. */
  readonly clickhouseEndpoint?: string;
  readonly credentials?: { readonly accessKeyId: string; readonly secretAccessKey: string };
  /** The IAM role ClickHouse assumes to read the bucket (production). */
  readonly roleArn?: string;
}

export interface IngestGcsConfiguration {
  readonly provider: "gcs";
  readonly bucket: string;
  /** How long ClickHouse's signed read URL lasts: longer than one load. */
  readonly signedUrlSeconds: number;
}

/** Where browsers upload and the worker reads. */
export type IngestStorage =
  (IngestS3Configuration & { readonly provider: "s3" }) | IngestGcsConfiguration;

export interface IngestConfiguration {
  readonly databaseUrl: string;
  readonly workerId: string;
  readonly concurrency: number;
  readonly pollIntervalMs: number;
  readonly leaseMs: number;
  readonly maxAttempts: number;
  readonly capacityIntervalMs: number;
  readonly heartbeatIntervalMs: number;
  readonly shutdownGraceMs: number;
  /** Exit after this long with no job; null runs until stopped. */
  readonly exitWhenIdleMs: number | null;
  /** Stop leasing after this long; null runs until stopped or idle. */
  readonly maxRuntimeMs: number | null;
  readonly stores: ReadonlyMap<string, StoreAdminCredential>;
  readonly storage: IngestStorage;
}

type Environment = NodeJS.ProcessEnv;

function integer(
  environment: Environment,
  name: string,
  fallback: number,
  { min = 1, max = 86_400_000 }: { readonly min?: number; readonly max?: number } = {},
) {
  const raw = environment[name]?.trim();
  const parsed = raw ? Number(raw) : fallback;
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} is invalid.`);
  }
  return parsed;
}

function httpUrl(value: string, name: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is invalid.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error(`${name} is invalid.`);
  return url;
}

/** Parses the credential map. Error messages name the store, never a value. */
export function storeAdminCredentials(
  raw: string | undefined,
  production: boolean,
): ReadonlyMap<string, StoreAdminCredential> {
  if (!raw?.trim()) throw new Error("UPLOAD_STORE_ADMIN_CREDENTIALS is required.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("UPLOAD_STORE_ADMIN_CREDENTIALS is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("UPLOAD_STORE_ADMIN_CREDENTIALS must be an object keyed by upload store id.");
  }
  const stores = new Map<string, StoreAdminCredential>();
  for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
    const entry = value as Partial<Record<keyof StoreAdminCredential, unknown>> | null;
    if (
      !entry ||
      typeof entry.url !== "string" ||
      typeof entry.username !== "string" ||
      typeof entry.password !== "string" ||
      !entry.username ||
      !entry.password
    ) {
      throw new Error(
        `UPLOAD_STORE_ADMIN_CREDENTIALS[${JSON.stringify(id)}] needs url, username and password.`,
      );
    }
    const url = httpUrl(entry.url, `UPLOAD_STORE_ADMIN_CREDENTIALS[${JSON.stringify(id)}].url`);
    if (production && url.protocol !== "https:") {
      throw new Error(`UPLOAD_STORE_ADMIN_CREDENTIALS[${JSON.stringify(id)}].url must use https.`);
    }
    stores.set(
      id,
      Object.freeze({ url: entry.url, username: entry.username, password: entry.password }),
    );
  }
  if (stores.size === 0) throw new Error("UPLOAD_STORE_ADMIN_CREDENTIALS lists no store.");
  return stores;
}

function s3Configuration(environment: Environment, production: boolean): IngestS3Configuration {
  const bucket = environment.UPLOAD_S3_BUCKET?.trim();
  if (!bucket) throw new Error("UPLOAD_S3_BUCKET is required.");
  const region = environment.UPLOAD_S3_REGION?.trim() || environment.AWS_REGION?.trim();
  if (!region) throw new Error("UPLOAD_S3_REGION is required.");
  const endpoint = environment.UPLOAD_S3_ENDPOINT?.trim();
  const clickhouseEndpoint = environment.UPLOAD_S3_CLICKHOUSE_ENDPOINT?.trim();
  const accessKeyId = environment.UPLOAD_S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = environment.UPLOAD_S3_SECRET_ACCESS_KEY?.trim();
  const roleArn = environment.UPLOAD_S3_ROLE_ARN?.trim();
  if (production && (endpoint || clickhouseEndpoint || accessKeyId || secretAccessKey)) {
    throw new Error(
      "UPLOAD_S3_ENDPOINT, UPLOAD_S3_CLICKHOUSE_ENDPOINT and UPLOAD_S3_*_KEY are for local development only.",
    );
  }
  if (Boolean(accessKeyId) !== Boolean(secretAccessKey)) {
    throw new Error(
      "Set both UPLOAD_S3_ACCESS_KEY_ID and UPLOAD_S3_SECRET_ACCESS_KEY, or neither.",
    );
  }
  if (!roleArn && !accessKeyId) {
    throw new Error(
      "UPLOAD_S3_ROLE_ARN is required (the role ClickHouse assumes to read uploads).",
    );
  }
  if (roleArn && !/^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]+$/.test(roleArn)) {
    throw new Error("UPLOAD_S3_ROLE_ARN is invalid.");
  }
  if (endpoint) httpUrl(endpoint, "UPLOAD_S3_ENDPOINT");
  if (clickhouseEndpoint) httpUrl(clickhouseEndpoint, "UPLOAD_S3_CLICKHOUSE_ENDPOINT");
  return Object.freeze({
    bucket,
    region,
    ...(endpoint ? { endpoint } : {}),
    ...(clickhouseEndpoint ? { clickhouseEndpoint } : {}),
    ...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {}),
    ...(roleArn ? { roleArn } : {}),
  });
}

function storageConfiguration(environment: Environment, production: boolean): IngestStorage {
  const gcsBucket = environment.UPLOAD_GCS_BUCKET?.trim();
  if (!gcsBucket) return { provider: "s3", ...s3Configuration(environment, production) };
  const s3 = Object.keys(environment).filter(
    (name) => name.startsWith("UPLOAD_S3_") && environment[name]?.trim(),
  );
  if (s3.length) throw new Error(`Set UPLOAD_GCS_BUCKET or ${s3.join(", ")}, not both.`);
  if (!isGcsBucketName(gcsBucket)) throw new Error("UPLOAD_GCS_BUCKET is invalid.");
  return Object.freeze({
    provider: "gcs",
    bucket: gcsBucket,
    signedUrlSeconds: integer(environment, "UPLOAD_GCS_SIGNED_URL_SECONDS", 3_600, {
      min: 600,
      max: 43_200,
    }),
  });
}

export function ingestConfiguration(environment: Environment): IngestConfiguration {
  const production = environment.NODE_ENV === "production";
  const databaseUrl = environment.INGEST_DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("INGEST_DATABASE_URL is required.");
  if (
    production &&
    (databaseUrl === environment.DATABASE_URL?.trim() ||
      databaseUrl === environment.EXECUTOR_DATABASE_URL?.trim())
  ) {
    throw new Error(
      "INGEST_DATABASE_URL must be the ingest worker's own role, not the web or executor URL.",
    );
  }
  // Lease guards compare owners, so every run needs its own: a Cloud Run job
  // execution and task, or the container's hostname and pid.
  const cloudRunExecution = environment.CLOUD_RUN_EXECUTION?.trim();
  const workerId =
    environment.INGEST_WORKER_ID?.trim() ||
    (cloudRunExecution
      ? `${cloudRunExecution}-${environment.CLOUD_RUN_TASK_INDEX?.trim() || "0"}`
      : `${environment.HOSTNAME?.trim() || "ingest"}-${process.pid}`);
  return Object.freeze({
    databaseUrl,
    workerId: workerId.slice(0, 200),
    concurrency: integer(environment, "INGEST_CONCURRENCY", 2, { max: 16 }),
    pollIntervalMs: integer(environment, "INGEST_POLL_INTERVAL_MS", 2_000, {
      min: 100,
      max: 60_000,
    }),
    // A heartbeat renews it every third, so this bounds only a crashed worker's hold.
    leaseMs: integer(environment, "INGEST_LEASE_MS", 120_000, { min: 10_000, max: 3_600_000 }),
    maxAttempts: integer(environment, "INGEST_MAX_ATTEMPTS", 5, { max: 50 }),
    capacityIntervalMs: integer(environment, "INGEST_CAPACITY_INTERVAL_MS", 300_000, {
      min: 10_000,
    }),
    heartbeatIntervalMs: integer(environment, "INGEST_HEARTBEAT_INTERVAL_MS", 60_000, {
      min: 1_000,
    }),
    // Below ECS's 120 s stopTimeout ceiling; a job cut off is re-leased later.
    shutdownGraceMs: integer(environment, "INGEST_SHUTDOWN_GRACE_MS", 90_000, {
      min: 0,
      max: 600_000,
    }),
    exitWhenIdleMs: environment.INGEST_EXIT_WHEN_IDLE_MS?.trim()
      ? integer(environment, "INGEST_EXIT_WHEN_IDLE_MS", 0, { min: 1_000, max: 3_600_000 })
      : null,
    maxRuntimeMs: environment.INGEST_MAX_RUNTIME_MS?.trim()
      ? integer(environment, "INGEST_MAX_RUNTIME_MS", 0, { min: 60_000, max: 86_400_000 })
      : null,
    stores: storeAdminCredentials(environment.UPLOAD_STORE_ADMIN_CREDENTIALS, production),
    storage: storageConfiguration(environment, production),
  });
}
