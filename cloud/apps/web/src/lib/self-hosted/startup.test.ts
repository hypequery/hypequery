import { describe, expect, it, vi } from "vitest";

import type { MigrationSession } from "./migrations";
import { StartupError, runsSelfHostedStartup, startSelfHostedInstance } from "./startup";

// A self-hosted production instance on one machine. Generated for this test.
const instance = {
  NODE_ENV: "production",
  DATABASE_URL: "postgresql://hypequery:secret@postgres:5432/hypequery",
  BETTER_AUTH_SECRET: "a-secure-self-hosted-secret-value-0123",
  BETTER_AUTH_URL: "https://analytics.example.com",
  HYPEQUERY_CUSTOMER_DOMAIN: "customers.example.net",
  HYPEQUERY_SEALING_PUBLIC_KEY: "MCowBQYDK2VuAyEAdkgkQPPbvQ/yRASxbWkOvQF+rQKvNRU7nKSFVr6vBi0=",
  HYPEQUERY_WEB_SECRETS_KEYS: `1:${Buffer.alloc(32, 7).toString("base64")}`,
};

function dependencies(options: { connectError?: Error; migrateError?: Error } = {}) {
  const calls: string[] = [];
  const session: MigrationSession = {
    async query(sql) {
      calls.push(sql);
      return sql.includes("pg_roles") ? [{ found: 1 }] : [];
    },
    async migrate() {
      calls.push("migrate");
      if (options.migrateError) throw options.migrateError;
    },
    async close() {
      calls.push("close");
    },
  };
  const openSession = vi.fn(async (url: string) => {
    calls.push(`open ${url}`);
    if (options.connectError) throw options.connectError;
    return session;
  });
  const log = vi.fn();
  const initialize = vi.fn(async () => {
    calls.push("initialize");
  });
  return { calls, openSession, initialize, log };
}

describe("self-hosted start-up", () => {
  it("runs only for a self-hosted production server", () => {
    expect(runsSelfHostedStartup(instance)).toBe(true);
    expect(runsSelfHostedStartup({ ...instance, NODE_ENV: "development" })).toBe(false);
    expect(runsSelfHostedStartup({ ...instance, HYPEQUERY_CLOUD_REGION: "eu" })).toBe(false);
    expect(runsSelfHostedStartup({ ...instance, NEXT_PHASE: "phase-production-build" })).toBe(
      false,
    );
  });

  it("does nothing on our hosted deployment", async () => {
    const deps = dependencies();
    await startSelfHostedInstance({ ...instance, HYPEQUERY_CLOUD_REGION: "eu" }, deps);
    expect(deps.openSession).not.toHaveBeenCalled();
  });

  it("migrates before serving", async () => {
    const deps = dependencies();
    await startSelfHostedInstance(
      { ...instance, HYPEQUERY_EXECUTOR_DATABASE_ROLE: "hypequery_executor" },
      deps,
    );
    expect(deps.calls[0]).toBe(`open ${instance.DATABASE_URL}`);
    expect(deps.calls).toContain("migrate");
    expect(deps.calls.some((call) => call.startsWith("GRANT SELECT"))).toBe(true);
    expect(deps.calls.at(-1)).toBe("close");
  });

  it("reports every configuration problem and never opens the database", async () => {
    const deps = dependencies();
    const start = startSelfHostedInstance(
      {
        ...instance,
        HYPEQUERY_CUSTOMER_DOMAIN: "",
        BETTER_AUTH_SECRET: "short",
        HYPEQUERY_AUTO_MIGRATION_DISABLED: "yes",
      },
      deps,
    );
    await expect(start).rejects.toThrow(StartupError);
    await expect(start).rejects.toThrow(/HYPEQUERY_CUSTOMER_DOMAIN is required/);
    await expect(start).rejects.toThrow(/at least 32 characters/);
    await expect(start).rejects.toThrow(/HYPEQUERY_AUTO_MIGRATION_DISABLED must be/);
    expect(deps.openSession).not.toHaveBeenCalled();
  });

  it("leaves migrations to the operator when asked", async () => {
    const deps = dependencies();
    await startSelfHostedInstance({ ...instance, HYPEQUERY_AUTO_MIGRATION_DISABLED: "true" }, deps);
    expect(deps.openSession).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining("not applied"));
  });

  it("runs init after the migrations and under the same lock, and not without HYPEQUERY_INIT_*", async () => {
    const without = dependencies();
    await startSelfHostedInstance(instance, without);
    expect(without.initialize).not.toHaveBeenCalled();

    const deps = dependencies();
    await startSelfHostedInstance(
      {
        ...instance,
        HYPEQUERY_INIT_USER_EMAIL: "owner@example.com",
        HYPEQUERY_INIT_USER_PASSWORD: "a-long-enough-password",
      },
      deps,
    );
    expect(deps.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ email: "owner@example.com" }) }),
    );
    expect(deps.calls.slice(1).map((call) => call.replace(/^SELECT (\w+).*/, "$1"))).toEqual([
      "pg_advisory_lock",
      "migrate",
      "initialize",
      "pg_advisory_unlock",
      "close",
    ]);
  });

  it("takes the lock for init when the operator applies the migrations", async () => {
    const deps = dependencies();
    await startSelfHostedInstance(
      {
        ...instance,
        HYPEQUERY_AUTO_MIGRATION_DISABLED: "true",
        HYPEQUERY_INIT_USER_EMAIL: "owner@example.com",
        HYPEQUERY_INIT_USER_PASSWORD: "a-long-enough-password",
      },
      deps,
    );
    expect(deps.calls).not.toContain("migrate");
    expect(deps.calls[1]).toMatch(/pg_advisory_lock/);
    expect(deps.calls[2]).toBe("initialize");
  });

  it("refuses a half-given init before touching the database", async () => {
    const deps = dependencies();
    await expect(
      startSelfHostedInstance({ ...instance, HYPEQUERY_INIT_ORG_NAME: "Acme" }, deps),
    ).rejects.toThrow(/HYPEQUERY_INIT_USER_EMAIL and HYPEQUERY_INIT_USER_PASSWORD are required/);
    expect(deps.openSession).not.toHaveBeenCalled();
  });

  it("stops when init fails", async () => {
    const deps = dependencies();
    deps.initialize.mockRejectedValueOnce(new Error("slug taken"));
    await expect(
      startSelfHostedInstance(
        {
          ...instance,
          HYPEQUERY_INIT_USER_EMAIL: "owner@example.com",
          HYPEQUERY_INIT_USER_PASSWORD: "a-long-enough-password",
        },
        deps,
      ),
    ).rejects.toThrow(/Init \(HYPEQUERY_INIT_\*\) failed: slug taken/);
  });

  it("says why Postgres could not be reached", async () => {
    const deps = dependencies({ connectError: new Error("password authentication failed") });
    await expect(startSelfHostedInstance(instance, deps)).rejects.toThrow(
      /Could not connect to Postgres \(DATABASE_URL\): password authentication failed/,
    );
  });

  it("stops on a failed migration and closes the session", async () => {
    const deps = dependencies({ migrateError: new Error("syntax error") });
    await expect(startSelfHostedInstance(instance, deps)).rejects.toThrow(
      /Database migration failed: syntax error/,
    );
    expect(deps.calls.at(-1)).toBe("close");
  });
});
