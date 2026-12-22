import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const databaseUrl = process.env.ISOLATION_DATABASE_URL?.trim();
if (!databaseUrl) {
  throw new Error("ISOLATION_DATABASE_URL must name a migrated app database.");
}

/**
 * Tenant and organisation isolation against a real, migrated Postgres.
 *
 * The rest of the server environment is placeholder configuration: these
 * suites never send email or sign anyone in, but the database module validates
 * the whole environment when it loads.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": path.join(path.dirname(fileURLToPath(import.meta.url)), "src"),
      "@hypequery/onboard-engine": path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        "../../packages/onboard-engine/src",
      ),
    },
  },
  test: {
    include: ["src/**/*.isolation.test.ts"],
    // One database is shared by every file, so files run one at a time.
    fileParallelism: false,
    env: {
      DATABASE_URL: databaseUrl,
      BETTER_AUTH_SECRET: "isolation-suite-secret-not-for-production",
      BETTER_AUTH_URL: "http://localhost:3000",
      AUTH_RESEND_KEY: "re_isolation_placeholder",
      EMAIL_FROM: "isolation@example.com",
      NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: "false",
      // Our hosted deployment (decision 0034).
      HYPEQUERY_CLOUD_REGION: "test",
      // A placeholder signing key, so the embed token suites can mint.
      EMBED_TOKEN_SIGNING_KEYS: JSON.stringify({
        isolation: Buffer.alloc(32, 1).toString("base64"),
      }),
      EMBED_TOKEN_CURRENT_KEY_ID: "isolation",
      // A local stack, whatever the shell or CI job exports: CI's job-wide
      // environment names an AWS KMS key, and with one set the local
      // development decrypt path these suites exercise refuses (decision 0021).
      CLICKHOUSE_KMS_KEY_ID: "",
      AWS_REGION: "",
      GCP_KMS_CREDENTIALS_KEY: "",
      GCP_KMS_WEB_SECRETS_KEY: "",
    },
  },
});
