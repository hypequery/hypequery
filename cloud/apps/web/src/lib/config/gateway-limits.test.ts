import { describe, expect, it } from "vitest";
import {
  BETA_GATEWAY_EXECUTION_LIMITS,
  gatewayExecutionLimitsFromEnvironment,
  LOCAL_GATEWAY_EXECUTION_LIMITS,
  parseGatewayExecutionLimits,
} from "./gateway-limits";

function parse(environment: Record<string, string | undefined>) {
  const errors: string[] = [];
  return { limits: parseGatewayExecutionLimits(environment, errors), errors };
}

describe("gateway execution limits", () => {
  it("keeps the tight limits for local development", () => {
    expect(parse({ NODE_ENV: "development" })).toEqual({
      limits: LOCAL_GATEWAY_EXECUTION_LIMITS,
      errors: [],
    });
  });

  // An unset variable must never ship the development ceiling to customers.
  it("defaults production to the dashboard-sized beta limits", () => {
    expect(parse({ NODE_ENV: "production" })).toEqual({
      limits: BETA_GATEWAY_EXECUTION_LIMITS,
      errors: [],
    });
    expect(BETA_GATEWAY_EXECUTION_LIMITS.maxConcurrentPerIdentity).toBeGreaterThanOrEqual(8);
  });

  it("reads each limit from the environment", () => {
    expect(
      parse({
        NODE_ENV: "production",
        HYPEQUERY_GATEWAY_MAX_CONCURRENT: "128",
        HYPEQUERY_GATEWAY_MAX_CONCURRENT_PER_IDENTITY: "12",
        HYPEQUERY_GATEWAY_MAX_REQUESTS_PER_WINDOW: "1200",
        HYPEQUERY_GATEWAY_RATE_WINDOW_MS: "30000",
      }),
    ).toEqual({
      limits: {
        maxConcurrentGlobal: 128,
        maxConcurrentPerIdentity: 12,
        maxRequestsPerWindow: 1200,
        windowMs: 30_000,
      },
      errors: [],
    });
  });

  it.each([
    ["HYPEQUERY_GATEWAY_MAX_CONCURRENT", "0"],
    ["HYPEQUERY_GATEWAY_MAX_CONCURRENT_PER_IDENTITY", "many"],
    ["HYPEQUERY_GATEWAY_MAX_REQUESTS_PER_WINDOW", "2.5"],
    ["HYPEQUERY_GATEWAY_RATE_WINDOW_MS", "-1"],
  ])("reports %s=%s", (name, value) => {
    expect(parse({ [name]: value }).errors).toEqual([expect.stringContaining(name)]);
  });

  it("refuses a per-identity limit above the instance limit", () => {
    expect(
      parse({
        HYPEQUERY_GATEWAY_MAX_CONCURRENT: "4",
        HYPEQUERY_GATEWAY_MAX_CONCURRENT_PER_IDENTITY: "8",
      }).errors,
    ).toEqual([expect.stringContaining("must not exceed")]);
  });

  it.each([
    [
      "HYPEQUERY_GATEWAY_ENVIRONMENT_REQUESTS_PER_MINUTE",
      "HYPEQUERY_GATEWAY_PROJECT_REQUESTS_PER_MINUTE",
    ],
    ["HYPEQUERY_GATEWAY_ENVIRONMENT_BURST", "HYPEQUERY_GATEWAY_PROJECT_BURST"],
  ])("refuses the pre-track-X %s, naming %s", (legacy, replacement) => {
    expect(parse({ [legacy]: "100" }).errors).toEqual([
      `${legacy} was renamed: set ${replacement} instead.`,
    ]);
    expect(() => gatewayExecutionLimitsFromEnvironment({ [legacy]: "100" })).toThrow(replacement);
  });

  it("throws outside server startup when a value is invalid", () => {
    expect(() =>
      gatewayExecutionLimitsFromEnvironment({ HYPEQUERY_GATEWAY_MAX_CONCURRENT: "0" }),
    ).toThrow(/HYPEQUERY_GATEWAY_MAX_CONCURRENT/);
  });
});
