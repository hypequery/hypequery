import { describe, expect, it } from "vitest";
import {
  ExecutorNotConfiguredError,
  isExecutionPoolConfigured,
  resolveExecutionPool,
} from "./executor-destination";

const TOKEN = "executor-token-that-is-long-enough-to-pass";
const target = { projectId: "project-id" };

function env(overrides: Record<string, string | undefined> = {}) {
  return {
    HYPEQUERY_EXECUTOR_URL: "https://executor.internal",
    HYPEQUERY_EXECUTOR_TOKEN: TOKEN,
    ...overrides,
  };
}

describe("execution pool resolution", () => {
  it("resolves the default pool from configuration", () => {
    const pool = resolveExecutionPool(target, env());

    expect(pool.name).toBe("default");
    expect(pool.url.href).toBe("https://executor.internal/");
    expect(pool.token).toBe(TOKEN);
  });

  it("refuses a missing url or token rather than defaulting", () => {
    expect(() => resolveExecutionPool(target, env({ HYPEQUERY_EXECUTOR_URL: undefined }))).toThrow(
      ExecutorNotConfiguredError,
    );
    expect(() =>
      resolveExecutionPool(target, env({ HYPEQUERY_EXECUTOR_TOKEN: undefined })),
    ).toThrow(ExecutorNotConfiguredError);
  });

  it("refuses a token short enough to be a placeholder", () => {
    expect(() => resolveExecutionPool(target, env({ HYPEQUERY_EXECUTOR_TOKEN: "short" }))).toThrow(
      /too short/,
    );
  });

  // Plain HTTP is for local development and for a self-hosted instance, whose
  // operator owns the network. On our hosted deployment this hop carries a
  // principal and a resolved tenant.
  it("allows http outside production and refuses it on our hosted deployment", () => {
    expect(() =>
      resolveExecutionPool(target, env({ HYPEQUERY_EXECUTOR_URL: "http://127.0.0.1:8080" })),
    ).not.toThrow();
    expect(() =>
      resolveExecutionPool(
        target,
        env({
          HYPEQUERY_EXECUTOR_URL: "http://127.0.0.1:8080",
          NODE_ENV: "production",
          HYPEQUERY_CLOUD_REGION: "eu",
        }),
      ),
    ).toThrow(/https in production/);
  });

  it("allows http to a self-hosted instance's executor in production", () => {
    const pool = resolveExecutionPool(
      target,
      env({ HYPEQUERY_EXECUTOR_URL: "http://executor:8080", NODE_ENV: "production" }),
    );
    expect(pool.url.href).toBe("http://executor:8080/");
  });

  it("refuses a url carrying a query or fragment", () => {
    for (const url of ["https://executor.internal?pool=eu", "https://executor.internal#eu"]) {
      expect(() => resolveExecutionPool(target, env({ HYPEQUERY_EXECUTOR_URL: url }))).toThrow(
        /query or fragment/,
      );
    }
  });

  it("refuses a non-http protocol", () => {
    expect(() =>
      resolveExecutionPool(target, env({ HYPEQUERY_EXECUTOR_URL: "file:///etc/passwd" })),
    ).toThrow(/http or https/);
  });

  // Merge gate: no public input controls the destination. The strongest form of
  // that guarantee is a resolver with no parameter that could carry one, so
  // this asserts the signature rather than a behaviour.
  it("takes no input that a request could influence", () => {
    // Two different targets, one pool: routing comes from configuration only.
    const a = resolveExecutionPool({ projectId: "project-a" }, env());
    const b = resolveExecutionPool({ projectId: "project-b" }, env());

    expect(a.url.href).toBe(b.url.href);
    expect(resolveExecutionPool.length).toBeLessThanOrEqual(2);
  });

  it("reports configuration without throwing", () => {
    expect(isExecutionPoolConfigured(env())).toBe(true);
    expect(isExecutionPoolConfigured(env({ HYPEQUERY_EXECUTOR_URL: undefined }))).toBe(false);
  });
});
