import { describe, expect, it } from "vitest";
import { DEFAULT_ADMISSION_LIMITS } from "./admission.js";
import { DEFAULT_DATABASE_POOL, executorConfiguration } from "./configuration.js";
import { DEFAULT_QUERY_LIMITS } from "./query-limits.js";
import { generateSealingKeyPair } from "@hypequery-app/execution-contract/local-sealing";

const BASE = {
  HYPEQUERY_EXECUTOR_TOKEN: "executor-token-that-is-long-enough-to-pass",
  EXECUTOR_DATABASE_URL: "postgres://executor@localhost/cloud",
};

describe("executor admission configuration", () => {
  it("uses the interim defaults when nothing is set", () => {
    expect(executorConfiguration(BASE).admission).toEqual(DEFAULT_ADMISSION_LIMITS);
  });

  it("reads each limit from the environment", () => {
    const { admission } = executorConfiguration({
      ...BASE,
      HYPEQUERY_EXECUTOR_MAX_CONCURRENT: "64",
      HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_ORGANIZATION: "24",
      HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_PROJECT: "12",
      HYPEQUERY_EXECUTOR_MAX_QUEUED: "10",
      HYPEQUERY_EXECUTOR_MAX_QUEUE_WAIT_MS: "500",
    });

    expect(admission).toEqual({
      maxConcurrent: 64,
      maxConcurrentPerOrganization: 24,
      maxConcurrentPerProject: 12,
      maxQueued: 10,
      // Never more than the queue itself.
      maxQueuedPerOrganization: 10,
      maxQueueWaitMs: 500,
    });
  });

  it("allows waiting to be disabled", () => {
    const { admission } = executorConfiguration({
      ...BASE,
      HYPEQUERY_EXECUTOR_MAX_QUEUED: "0",
      HYPEQUERY_EXECUTOR_MAX_QUEUE_WAIT_MS: "0",
    });

    expect(admission).toMatchObject({
      maxQueued: 0,
      maxQueuedPerOrganization: 0,
      maxQueueWaitMs: 0,
    });
  });

  it.each([
    ["HYPEQUERY_EXECUTOR_MAX_CONCURRENT", "0"],
    ["HYPEQUERY_EXECUTOR_MAX_CONCURRENT", "lots"],
    ["HYPEQUERY_EXECUTOR_MAX_QUEUED", "-1"],
    ["HYPEQUERY_EXECUTOR_MAX_QUEUE_WAIT_MS", "60000"],
    ["HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_PROJECT", "1.5"],
  ])("refuses %s=%s at startup", (name, value) => {
    expect(() => executorConfiguration({ ...BASE, [name]: value })).toThrow(name);
  });

  it("refuses a per-organisation limit larger than the instance", () => {
    expect(() =>
      executorConfiguration({
        ...BASE,
        HYPEQUERY_EXECUTOR_MAX_CONCURRENT: "8",
        HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_ORGANIZATION: "16",
      }),
    ).toThrow(/must not exceed/);
  });

  it("refuses the pre-track-X per-environment variable, naming its replacement", () => {
    expect(() =>
      executorConfiguration({
        ...BASE,
        HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_ENVIRONMENT: "8",
      }),
    ).toThrow(/HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_PROJECT/);
  });

  it("refuses a per-project limit larger than the organisation's", () => {
    expect(() =>
      executorConfiguration({
        ...BASE,
        HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_ORGANIZATION: "4",
        HYPEQUERY_EXECUTOR_MAX_CONCURRENT_PER_PROJECT: "8",
      }),
    ).toThrow(/must not exceed/);
  });

  it("uses the default per-query limits", () => {
    expect(executorConfiguration(BASE).queryLimits).toEqual(DEFAULT_QUERY_LIMITS);
  });

  it.each([
    ["HYPEQUERY_EXECUTOR_QUERY_MAX_EXECUTION_SECONDS", "30"],
    ["HYPEQUERY_EXECUTOR_QUERY_MAX_THREADS", "0"],
    ["HYPEQUERY_EXECUTOR_QUERY_MAX_MEMORY_BYTES", "1024"],
    ["HYPEQUERY_EXECUTOR_QUERY_MAX_RESULT_ROWS", "10000"],
  ])("refuses per-query limit %s=%s at startup", (name, value) => {
    expect(() => executorConfiguration({ ...BASE, [name]: value })).toThrow(name);
  });

  it("requires the KMS key id in production so a misconfigured task never becomes ready", () => {
    const production = { ...BASE, NODE_ENV: "production", AWS_REGION: "eu-central-1" };
    expect(() => executorConfiguration(production)).toThrow(
      "CLICKHOUSE_KMS_KEY_ID is required in production.",
    );
    expect(() => executorConfiguration({ ...production, CLICKHOUSE_KMS_KEY_ID: " " })).toThrow(
      "CLICKHOUSE_KMS_KEY_ID is required in production.",
    );
    expect(() =>
      executorConfiguration({
        ...production,
        CLICKHOUSE_KMS_KEY_ID: "arn:aws:kms:eu-central-1:1:key/k",
      }),
    ).not.toThrow();
    expect(() => executorConfiguration(BASE)).not.toThrow();
  });

  it("accepts Google Cloud KMS in production without any AWS variable", () => {
    const production = { ...BASE, NODE_ENV: "production" };
    expect(() =>
      executorConfiguration({
        ...production,
        GCP_KMS_CREDENTIALS_KEY:
          "projects/hypequery-prod/locations/europe-west3/keyRings/hypequery/cryptoKeys/clickhouse-credentials",
      }),
    ).not.toThrow();
    expect(() =>
      executorConfiguration({ ...production, GCP_KMS_CREDENTIALS_KEY: "clickhouse-credentials" }),
    ).toThrow("GCP_KMS_CREDENTIALS_KEY must be");
  });

  it("accepts sealing keys in production without a KMS (decision 0034)", () => {
    const production = { ...BASE, NODE_ENV: "production" };
    expect(() =>
      executorConfiguration({
        ...production,
        HYPEQUERY_SEALING_PRIVATE_KEYS: generateSealingKeyPair().privateKey,
      }),
    ).not.toThrow();
    expect(() =>
      executorConfiguration({ ...production, HYPEQUERY_SEALING_PRIVATE_KEYS: "not-a-key" }),
    ).toThrow("HYPEQUERY_SEALING_PRIVATE_KEYS must");
  });

  it("never lets production reach private ClickHouse hosts", () => {
    expect(
      executorConfiguration({ ...BASE, HYPEQUERY_EXECUTOR_ALLOW_PRIVATE_CLICKHOUSE: "true" }),
    ).toMatchObject({ allowPrivateClickHouse: true });
    expect(() =>
      executorConfiguration({
        ...BASE,
        NODE_ENV: "production",
        AWS_REGION: "eu-central-1",
        CLICKHOUSE_KMS_KEY_ID: "arn:aws:kms:eu-central-1:1:key/k",
        HYPEQUERY_EXECUTOR_ALLOW_PRIVATE_CLICKHOUSE: "true",
      }),
    ).toThrow(/cannot be enabled in production/);
    expect(executorConfiguration(BASE).allowPrivateClickHouse).toBe(false);
  });

  it("reads a self-hosted operator's ClickHouse allowlists, in production too", () => {
    const production = {
      ...BASE,
      NODE_ENV: "production",
      HYPEQUERY_SEALING_PRIVATE_KEYS: generateSealingKeyPair().privateKey,
    };
    const open = executorConfiguration({
      ...production,
      HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS: "clickhouse",
    }).networkPolicy;
    expect(open.permits("clickhouse", "172.18.0.4")).toBe(true);
    expect(open.permits("clickhouse", "169.254.169.254")).toBe(false);
    expect(
      executorConfiguration(production).networkPolicy.permits("clickhouse", "172.18.0.4"),
    ).toBe(false);
    expect(() =>
      executorConfiguration({ ...production, HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES: "nope" }),
    ).toThrow("HYPEQUERY_CLICKHOUSE_ALLOWED_IP_RANGES");
    expect(() =>
      executorConfiguration({
        ...production,
        HYPEQUERY_CLOUD_REGION: "eu",
        HYPEQUERY_CLICKHOUSE_ALLOWED_HOSTS: "clickhouse",
      }),
    ).toThrow("are for self-hosted instances");
  });
});

describe("executor database pool configuration", () => {
  it("bounds the pool and both timeouts by default", () => {
    expect(executorConfiguration(BASE).databasePool).toEqual(DEFAULT_DATABASE_POOL);
    expect(DEFAULT_DATABASE_POOL).toEqual({
      max: 10,
      connectionTimeoutMs: 5_000,
      queryTimeoutMs: 10_000,
    });
  });

  it("reads each setting from the environment", () => {
    expect(
      executorConfiguration({
        ...BASE,
        EXECUTOR_DATABASE_POOL_MAX: "4",
        EXECUTOR_DATABASE_CONNECT_TIMEOUT_MS: "2000",
        EXECUTOR_DATABASE_QUERY_TIMEOUT_MS: "3000",
      }).databasePool,
    ).toEqual({ max: 4, connectionTimeoutMs: 2_000, queryTimeoutMs: 3_000 });
  });

  it.each([
    ["EXECUTOR_DATABASE_POOL_MAX", "0"],
    ["EXECUTOR_DATABASE_POOL_MAX", "101"],
    ["EXECUTOR_DATABASE_CONNECT_TIMEOUT_MS", "0"],
    ["EXECUTOR_DATABASE_CONNECT_TIMEOUT_MS", "60000"],
    ["EXECUTOR_DATABASE_QUERY_TIMEOUT_MS", "1.5"],
    ["EXECUTOR_DATABASE_QUERY_TIMEOUT_MS", "31000"],
  ])("refuses %s=%s rather than running unbounded", (name, value) => {
    expect(() => executorConfiguration({ ...BASE, [name]: value })).toThrow(`${name} is invalid.`);
  });
});
