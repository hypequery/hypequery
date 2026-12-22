import { describe, expect, it, vi } from "vitest";

import { checkReadiness, hasRequiredConfiguration } from "./readiness";

const base = {
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://localhost/hypequery",
  BETTER_AUTH_SECRET: "a-secure-development-secret-value",
  BETTER_AUTH_URL: "http://localhost:3000",
  AUTH_RESEND_KEY: "re_test",
  EMAIL_FROM: "login@example.com",
  NEXT_PUBLIC_GOOGLE_AUTH_ENABLED: "false",
};

describe("readiness", () => {
  it("requires production encryption configuration", () => {
    expect(hasRequiredConfiguration({ ...base, NODE_ENV: "production" })).toBe(false);
    expect(
      hasRequiredConfiguration({
        ...base,
        NODE_ENV: "production",
        BETTER_AUTH_URL: "https://cloud.example.com",
        HYPEQUERY_CLOUD_REGION: "eu",
        AWS_REGION: "eu-central-1",
        CLICKHOUSE_KMS_KEY_ID: "alias/cloud",
      }),
    ).toBe(true);
  });

  it("requires a self-hosted instance's customer domain in production", () => {
    const selfHosted = {
      ...base,
      NODE_ENV: "production",
      BETTER_AUTH_URL: "https://cloud.example.com",
      AWS_REGION: "eu-central-1",
      CLICKHOUSE_KMS_KEY_ID: "alias/cloud",
    };
    expect(hasRequiredConfiguration(selfHosted)).toBe(false);
    expect(
      hasRequiredConfiguration({
        ...selfHosted,
        HYPEQUERY_CUSTOMER_DOMAIN: "customers.example.net",
      }),
    ).toBe(true);
  });

  it("skips the database when configuration is incomplete", async () => {
    const checkDatabase = vi.fn();
    await expect(checkReadiness({ environment: {}, checkDatabase })).resolves.toEqual({
      ready: false,
      checks: { configuration: "fail", database: "skipped" },
    });
    expect(checkDatabase).not.toHaveBeenCalled();
  });

  it("reports database availability without exposing its error", async () => {
    await expect(
      checkReadiness({
        environment: base,
        checkDatabase: async () => {
          throw new Error("postgresql://user:secret@private-host/database");
        },
      }),
    ).resolves.toEqual({
      ready: false,
      checks: { configuration: "pass", database: "fail" },
    });
  });

  it("bounds the database check", async () => {
    await expect(
      checkReadiness({
        environment: base,
        checkDatabase: () => new Promise(() => undefined),
        timeoutMs: 1,
      }),
    ).resolves.toEqual({
      ready: false,
      checks: { configuration: "pass", database: "fail" },
    });
  });
});
