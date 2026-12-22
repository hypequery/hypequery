import { describe, expect, it } from "vitest";
import { createCloudGatewayExecutionLimiter, gatewayLimiterIdentity } from "./execution-limiter";

describe("Gateway execution limiter", () => {
  it("enforces per-identity concurrency and releases idempotently", () => {
    const limiter = createCloudGatewayExecutionLimiter({
      maxConcurrentGlobal: 4,
      maxConcurrentPerIdentity: 1,
    });
    const first = limiter.acquire("org:project:user", 0);
    expect(first.allowed).toBe(true);
    expect(limiter.acquire("org:project:user", 0)).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
      busy: true,
    });

    if (first.allowed) {
      first.release();
      first.release();
    }
    expect(limiter.acquire("org:project:user", 0).allowed).toBe(true);
  });

  it("enforces the global concurrency ceiling", () => {
    const limiter = createCloudGatewayExecutionLimiter({
      maxConcurrentGlobal: 1,
      maxConcurrentPerIdentity: 2,
    });

    expect(limiter.acquire("identity-a", 0).allowed).toBe(true);
    expect(limiter.acquire("identity-b", 0)).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
      busy: true,
    });
  });

  it("enforces and resets the rate window", () => {
    const limiter = createCloudGatewayExecutionLimiter({
      maxConcurrentGlobal: 2,
      maxConcurrentPerIdentity: 2,
      maxRequestsPerWindow: 1,
      windowMs: 1_000,
    });
    const first = limiter.acquire("identity", 0);
    if (first.allowed) first.release();

    expect(limiter.acquire("identity", 500)).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
    });
    expect(limiter.acquire("identity", 1_000).allowed).toBe(true);
  });

  it("gives one caller the same bucket on REST and MCP", () => {
    expect(gatewayLimiterIdentity("env-1", { kind: "credential", credentialId: "cred-1" })).toBe(
      "credential:env-1:cred-1",
    );
    expect(gatewayLimiterIdentity("env-1", { kind: "session", userId: "user-1" })).toBe(
      "session:env-1:user-1",
    );
  });

  it("gives each embedded end user their own bucket under the minting credential", () => {
    const identity = (subject: string) =>
      gatewayLimiterIdentity("env-1", { kind: "embed", credentialId: "cred-1", subject });
    expect(identity("user-1")).toBe("embed:env-1:cred-1:user-1");
    expect(identity("user-2")).not.toBe(identity("user-1"));
  });

  // Without a sweep, every credential and user ever seen stays in memory.
  it("forgets idle identities whose window has expired once it is tracking many", () => {
    const limiter = createCloudGatewayExecutionLimiter({
      maxConcurrentGlobal: 20_000,
      maxConcurrentPerIdentity: 1,
      maxRequestsPerWindow: 1,
      windowMs: 1_000,
    });
    for (let index = 0; index < 10_000; index += 1) {
      const permit = limiter.acquire(`identity-${index}`, 0);
      if (permit.allowed) permit.release();
    }
    const busy = limiter.acquire("identity-busy", 0);

    // A new identity after the window triggers the sweep; the idle ones go and
    // their spent windows go with them.
    expect(limiter.acquire("identity-new", 2_000).allowed).toBe(true);
    expect(limiter.acquire("identity-0", 2_000).allowed).toBe(true);
    // One still in flight is kept, so its concurrency is still enforced.
    expect(busy.allowed).toBe(true);
    expect(limiter.acquire("identity-busy", 2_000)).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
      busy: true,
    });
  });
});
