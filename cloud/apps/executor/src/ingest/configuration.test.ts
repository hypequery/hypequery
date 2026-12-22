import { describe, expect, it } from "vitest";
import { ingestConfiguration, storeAdminCredentials } from "./configuration.js";

const CREDENTIALS = JSON.stringify({
  "aws-eu-west-1-a": { url: "https://store.example:8443", username: "hq_ingest", password: "p" },
});
const ROLE = "arn:aws:iam::123456789012:role/hq-upload-reader";

const production = {
  NODE_ENV: "production",
  INGEST_DATABASE_URL: "postgres://ingest@db/hq",
  DATABASE_URL: "postgres://web@db/hq",
  EXECUTOR_DATABASE_URL: "postgres://executor@db/hq",
  UPLOAD_STORE_ADMIN_CREDENTIALS: CREDENTIALS,
  UPLOAD_S3_BUCKET: "hq-uploads",
  UPLOAD_S3_REGION: "eu-west-1",
  UPLOAD_S3_ROLE_ARN: ROLE,
};

describe("ingestConfiguration", () => {
  it("reads a production configuration", () => {
    const configuration = ingestConfiguration(production);
    expect(configuration.stores.get("aws-eu-west-1-a")?.username).toBe("hq_ingest");
    expect(configuration.storage).toEqual({
      provider: "s3",
      bucket: "hq-uploads",
      region: "eu-west-1",
      roleArn: ROLE,
    });
    expect(configuration.concurrency).toBe(2);
  });

  it("requires its own database URL in production", () => {
    expect(() => ingestConfiguration({ ...production, INGEST_DATABASE_URL: "" })).toThrow(
      /INGEST_DATABASE_URL is required/,
    );
    expect(() =>
      ingestConfiguration({ ...production, INGEST_DATABASE_URL: production.DATABASE_URL }),
    ).toThrow(/own role/);
    expect(() =>
      ingestConfiguration({ ...production, INGEST_DATABASE_URL: production.EXECUTOR_DATABASE_URL }),
    ).toThrow(/own role/);
  });

  it("lets local development share the web tier's URL and use static keys", () => {
    const configuration = ingestConfiguration({
      NODE_ENV: "development",
      INGEST_DATABASE_URL: "postgres://local/hq",
      DATABASE_URL: "postgres://local/hq",
      UPLOAD_STORE_ADMIN_CREDENTIALS: CREDENTIALS,
      UPLOAD_S3_BUCKET: "b",
      UPLOAD_S3_REGION: "us-east-1",
      UPLOAD_S3_ENDPOINT: "http://localhost:19000",
      UPLOAD_S3_CLICKHOUSE_ENDPOINT: "http://s3:9000",
      UPLOAD_S3_ACCESS_KEY_ID: "k",
      UPLOAD_S3_SECRET_ACCESS_KEY: "s",
    });
    expect(configuration.storage.credentials).toEqual({ accessKeyId: "k", secretAccessKey: "s" });
  });

  it("refuses local-only S3 settings in production", () => {
    expect(() =>
      ingestConfiguration({ ...production, UPLOAD_S3_ENDPOINT: "http://localhost:19000" }),
    ).toThrow(/local development only/);
  });

  it("needs a way for ClickHouse to read the bucket", () => {
    expect(() => ingestConfiguration({ ...production, UPLOAD_S3_ROLE_ARN: "" })).toThrow(
      /UPLOAD_S3_ROLE_ARN is required/,
    );
    expect(() => ingestConfiguration({ ...production, UPLOAD_S3_ROLE_ARN: "role'" })).toThrow(
      /UPLOAD_S3_ROLE_ARN is invalid/,
    );
  });

  it("validates numeric settings", () => {
    expect(() => ingestConfiguration({ ...production, INGEST_CONCURRENCY: "0" })).toThrow(
      /INGEST_CONCURRENCY is invalid/,
    );
  });
});

describe("ingestConfiguration on Google Cloud", () => {
  const google = {
    NODE_ENV: "production",
    INGEST_DATABASE_URL: "postgres://ingest@db/hq",
    UPLOAD_STORE_ADMIN_CREDENTIALS: CREDENTIALS,
    UPLOAD_GCS_BUCKET: "hypequery-prod-uploads",
  };

  it("reads a Cloud Storage bucket with no role or key", () => {
    const configuration = ingestConfiguration(google);
    expect(configuration.storage).toEqual({
      provider: "gcs",
      bucket: "hypequery-prod-uploads",
      signedUrlSeconds: 3600,
    });
    expect(configuration.exitWhenIdleMs).toBeNull();
  });

  it("gives each Cloud Run job execution and task its own lease owner", () => {
    expect(
      ingestConfiguration({
        ...google,
        CLOUD_RUN_EXECUTION: "hypequery-ingest-abc12",
        CLOUD_RUN_TASK_INDEX: "0",
      }).workerId,
    ).toBe("hypequery-ingest-abc12-0");
    expect(ingestConfiguration({ ...google, INGEST_MAX_RUNTIME_MS: "2700000" }).maxRuntimeMs).toBe(
      2_700_000,
    );
  });

  it("refuses S3 settings alongside the bucket", () => {
    expect(() => ingestConfiguration({ ...google, UPLOAD_S3_BUCKET: "hq-uploads" })).toThrow(
      /UPLOAD_GCS_BUCKET or UPLOAD_S3_BUCKET, not both/,
    );
  });

  it("validates the bucket, signed URL lifetime and idle exit", () => {
    expect(() => ingestConfiguration({ ...google, UPLOAD_GCS_BUCKET: "Bad_Bucket" })).toThrow(
      /UPLOAD_GCS_BUCKET is invalid/,
    );
    expect(() => ingestConfiguration({ ...google, UPLOAD_GCS_SIGNED_URL_SECONDS: "60" })).toThrow(
      /UPLOAD_GCS_SIGNED_URL_SECONDS is invalid/,
    );
    expect(
      ingestConfiguration({ ...google, INGEST_EXIT_WHEN_IDLE_MS: "60000" }).exitWhenIdleMs,
    ).toBe(60_000);
    expect(() => ingestConfiguration({ ...google, INGEST_EXIT_WHEN_IDLE_MS: "5" })).toThrow(
      /INGEST_EXIT_WHEN_IDLE_MS is invalid/,
    );
  });
});

describe("storeAdminCredentials", () => {
  it("never echoes a value in its errors", () => {
    const secret = "do-not-print-me";
    for (const raw of [
      `{"a": {"url": "https://x", "username": "u", "password": ""}, "p": "${secret}"}`,
      `not json ${secret}`,
      `["${secret}"]`,
    ]) {
      expect(() => storeAdminCredentials(raw, true)).toThrow();
      try {
        storeAdminCredentials(raw, true);
      } catch (error) {
        expect((error as Error).message).not.toContain(secret);
      }
    }
  });

  it("requires https in production", () => {
    expect(() =>
      storeAdminCredentials(
        JSON.stringify({ local: { url: "http://localhost:18123", username: "u", password: "p" } }),
        true,
      ),
    ).toThrow(/https/);
  });

  it("is required", () => {
    expect(() => storeAdminCredentials(undefined, false)).toThrow(/required/);
    expect(() => storeAdminCredentials("{}", false)).toThrow(/no store/);
  });
});
