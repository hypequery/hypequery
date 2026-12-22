import { describe, expect, it, vi } from "vitest";

import {
  BETA_SHARED_GATEWAY_LIMITS,
  type SharedGatewayLimits,
} from "@/lib/config/shared-gateway-limits";
import type { GatewayLimiterStore } from "./limiter-store";
import { createSharedGatewayLimiter } from "./shared-limiter";

function captureAdmissions() {
  const rates: Array<{ key: string; emissionMs: number; toleranceMs: number }> = [];
  const slots: Array<{ key: string; max: number }> = [];
  const store: GatewayLimiterStore = {
    async consumeRate(input) {
      rates.push(input);
      return { allowed: true };
    },
    async refundRate() {},
    async acquireLease(input) {
      slots.push(input);
      return true;
    },
    async releaseLease() {},
    async consumeQuota() {
      return true;
    },
    async refundQuota() {},
    async sweep() {},
  };
  return { store, rates, slots };
}

describe("shared gateway plan policy", () => {
  it("keeps beta allowances for an explicitly assigned organization", async () => {
    const { store, rates, slots } = captureAdmissions();
    const gateway = createSharedGatewayLimiter({
      store,
      defaults: BETA_SHARED_GATEWAY_LIMITS,
      policyOf: async () => ({ plan: "beta", limits: {} }),
    });
    const permit = await gateway.acquire({
      projectId: "env-1",
      organizationId: "org-1",
      identity: "credential:env-1:caller-1",
    });
    expect(permit.allowed).toBe(true);
    expect(rates.find((rate) => rate.key === "rate:organization:org-1")?.emissionMs).toBe(20);
    expect(
      rates.find((rate) => rate.key === "rate:identity:credential:env-1:caller-1")?.emissionMs,
    ).toBe(100);
    expect(slots.find((slot) => slot.key === "concurrency:organization:org-1")?.max).toBe(64);
    if (permit.allowed) permit.release();
  });

  it("keeps existing beta allowances for organizations with no assignment", async () => {
    const { store, rates, slots } = captureAdmissions();
    const gateway = createSharedGatewayLimiter({
      store,
      defaults: BETA_SHARED_GATEWAY_LIMITS,
      policyOf: async () => undefined,
    });
    const permit = await gateway.acquire({
      projectId: "env-2",
      organizationId: "org-2",
      identity: "credential:env-2:caller-2",
    });
    expect(permit.allowed).toBe(true);
    expect(rates.find((rate) => rate.key === "rate:organization:org-2")?.emissionMs).toBe(20);
    expect(slots.find((slot) => slot.key === "concurrency:organization:org-2")?.max).toBe(64);
    if (permit.allowed) permit.release();
  });
});

describe("shared gateway store outage", () => {
  it("falls back to the coarser bucket a scope names, so embedded users share their credential's", async () => {
    const failing: GatewayLimiterStore = {
      async consumeRate() {
        throw new Error("store unreachable");
      },
      async refundRate() {},
      async acquireLease() {
        throw new Error("store unreachable");
      },
      async releaseLease() {},
      async consumeQuota() {
        throw new Error("store unreachable");
      },
      async refundQuota() {},
      async sweep() {},
    };
    const identities: string[] = [];
    const gateway = createSharedGatewayLimiter({
      store: failing,
      defaults: BETA_SHARED_GATEWAY_LIMITS,
      organizationOf: async () => "org-1",
      policyOf: async () => undefined,
      onStoreUnavailable: () => undefined,
      fallback: {
        acquire(identity) {
          identities.push(identity);
          return { allowed: true, release() {} };
        },
      },
    });

    await gateway.acquire({
      projectId: "env-1",
      identity: "embed:env-1:cred-1:user-1",
      fallbackIdentity: "credential:env-1:cred-1",
    });
    await gateway.acquire({ projectId: "env-1", identity: "credential:env-1:cred-2" });

    expect(identities).toEqual(["credential:env-1:cred-1", "credential:env-1:cred-2"]);
  });

  it("falls back when the app's database can't name the project's organisation", async () => {
    const fallback = vi.fn(() => ({ allowed: true as const, release() {} }));
    const unavailable = vi.fn();
    const gateway = createSharedGatewayLimiter({
      store: captureAdmissions().store,
      defaults: BETA_SHARED_GATEWAY_LIMITS,
      organizationOf: async () => {
        throw new Error("database unreachable");
      },
      policyOf: async () => undefined,
      onStoreUnavailable: unavailable,
      fallback: { acquire: fallback },
    });

    await expect(gateway.acquire({ projectId: "env-1", identity: "a" })).resolves.toMatchObject({
      allowed: true,
    });
    expect(fallback).toHaveBeenCalledOnce();
    expect(unavailable).toHaveBeenCalledOnce();
  });

  it("starts a lease's clock when it is taken, not when admission began", async () => {
    let ticks = 0;
    const seen: { rate?: Date; lease?: Date } = {};
    const { store } = captureAdmissions();
    const gateway = createSharedGatewayLimiter({
      store: {
        ...store,
        async consumeRate(input) {
          seen.rate ??= input.now;
          return { allowed: true };
        },
        async acquireLease(input) {
          seen.lease ??= input.now;
          return true;
        },
      },
      defaults: BETA_SHARED_GATEWAY_LIMITS,
      organizationOf: async () => "org-1",
      policyOf: async () => undefined,
      now: () => new Date(Date.UTC(2026, 0, 1) + 1_000 * ticks++),
    });

    const permit = await gateway.acquire({ projectId: "env-1", identity: "a" });

    expect(permit.allowed).toBe(true);
    expect(seen.lease!.getTime()).toBeGreaterThan(seen.rate!.getTime());
  });

  it("rethrows a bug instead of admitting through the process-local fallback", async () => {
    const fallback = vi.fn(() => ({ allowed: true as const, release() {} }));
    const gateway = createSharedGatewayLimiter({
      store: captureAdmissions().store,
      // Malformed limits: reading them throws a TypeError, which is no outage.
      defaults: {} as never,
      organizationOf: async () => "org-1",
      policyOf: async () => undefined,
      onStoreUnavailable: () => undefined,
      fallback: { acquire: fallback },
    });

    await expect(gateway.acquire({ projectId: "env-1", identity: "a" })).rejects.toBeInstanceOf(
      TypeError,
    );
    expect(fallback).not.toHaveBeenCalled();
  });
});

/**
 * An in-memory store with the Postgres store's semantics (GCRA buckets, leases
 * and UTC-day counters), so the limiter's per-user logic is tested end to end.
 */
function memoryStore() {
  const tats = new Map<string, number>();
  const leases = new Map<string, Set<string>>();
  const quotas = new Map<string, number>();
  const store: GatewayLimiterStore = {
    async consumeRate({ key, emissionMs, toleranceMs, now }) {
      const at = now.getTime();
      const tat = Math.max(tats.get(key) ?? at, at);
      if (tat - at > toleranceMs) {
        return { allowed: false, retryAfterMs: Math.max(1, tat - at - toleranceMs) };
      }
      tats.set(key, tat + emissionMs);
      return { allowed: true };
    },
    async refundRate({ key, emissionMs }) {
      const tat = tats.get(key);
      if (tat !== undefined) tats.set(key, tat - emissionMs);
    },
    async acquireLease({ key, lease, max }) {
      const held = leases.get(key) ?? new Set<string>();
      if (held.size >= max) return false;
      held.add(lease);
      leases.set(key, held);
      return true;
    },
    async releaseLease({ key, lease }) {
      leases.get(key)?.delete(lease);
    },
    async consumeQuota({ key, day, limit }) {
      const count = quotas.get(`${key}|${day}`) ?? 0;
      if (count >= limit) return false;
      quotas.set(`${key}|${day}`, count + 1);
      return true;
    },
    async refundQuota({ key, day }) {
      const count = quotas.get(`${key}|${day}`) ?? 0;
      if (count > 0) quotas.set(`${key}|${day}`, count - 1);
    },
    async sweep() {},
  };
  return { store, quotas };
}

/** Generous shared limits, so only the per-user ones bind unless a test says otherwise. */
const WIDE: SharedGatewayLimits = {
  identity: { requestsPerMinute: 60_000, burst: 1_000, maxConcurrent: 1_000 },
  project: { requestsPerMinute: 60_000, burst: 1_000 },
  organization: { requestsPerMinute: 60_000, burst: 1_000, maxConcurrent: 1_000 },
  user: { requestsPerMinute: 60_000, burst: 1_000, dailyExecutions: 3 },
  tenant: { requestsPerMinute: 60_000, burst: 1_000, dailyExecutions: 1_000 },
};

describe("per-user MCP limits", () => {
  function setup(defaults: SharedGatewayLimits = WIDE, start = Date.UTC(2026, 9, 17, 12)) {
    const clock = { now: start };
    const { store, quotas } = memoryStore();
    const gateway = createSharedGatewayLimiter({
      store,
      defaults,
      organizationOf: async (projectId) => (projectId === "env-b" ? "org-2" : "org-1"),
      policyOf: async () => undefined,
      now: () => new Date(clock.now),
    });
    const call = async (userId: string | undefined, projectId = "env-a") => {
      const permit = await gateway.acquire({
        projectId,
        identity: userId ? `session:${projectId}:${userId}` : `credential:${projectId}:key`,
        ...(userId ? { user: { userId } } : {}),
      });
      if (permit.allowed) permit.release();
      return permit;
    };
    return { gateway, call, clock, quotas };
  }

  it("refuses a user past their daily quota until the UTC day ends", async () => {
    const { call } = setup(WIDE, Date.UTC(2026, 9, 17, 23, 0, 0));
    for (let index = 0; index < 3; index += 1) expect((await call("alice")).allowed).toBe(true);
    expect(await call("alice")).toEqual({
      allowed: false,
      retryAfterSeconds: 3_600,
      refusedBy: "user-daily-quota",
    });
  });

  it("isolates users: one exhausting their quota doesn't block another", async () => {
    const { call } = setup();
    for (let index = 0; index < 3; index += 1) await call("alice");
    expect((await call("alice")).allowed).toBe(false);
    expect((await call("bob")).allowed).toBe(true);
  });

  it("keys the quota by organisation and user, across that organisation's projects", async () => {
    const { call } = setup();
    await call("alice", "env-a");
    await call("alice", "env-c");
    await call("alice", "env-a");
    // env-c is in org-1 too, so the third call there used up the same quota.
    expect((await call("alice", "env-c")).allowed).toBe(false);
    // The same user in another organisation has a quota of their own.
    expect((await call("alice", "env-b")).allowed).toBe(true);
  });

  it("starts a fresh quota on the next UTC day", async () => {
    const { call, clock } = setup(WIDE, Date.UTC(2026, 9, 17, 23, 59, 0));
    for (let index = 0; index < 3; index += 1) await call("alice");
    expect((await call("alice")).allowed).toBe(false);
    clock.now += 60_000;
    expect((await call("alice")).allowed).toBe(true);
  });

  it("applies a per-user rate and names it", async () => {
    const { call } = setup({
      ...WIDE,
      user: { requestsPerMinute: 60, burst: 2, dailyExecutions: 1_000 },
    });
    expect((await call("alice")).allowed).toBe(true);
    expect((await call("alice")).allowed).toBe(true);
    expect(await call("alice")).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
      refusedBy: "user-rate",
    });
    expect((await call("bob")).allowed).toBe(true);
  });

  it("still caps every user together with the organisation's limit", async () => {
    const { call } = setup({
      ...WIDE,
      organization: { requestsPerMinute: 60, burst: 2, maxConcurrent: 1_000 },
    });
    expect((await call("alice")).allowed).toBe(true);
    expect((await call("bob")).allowed).toBe(true);
    const refused = await call("carol");
    expect(refused).toEqual({ allowed: false, retryAfterSeconds: 1 });
    // A user with quota left is still refused by the organisation, generically.
    expect(refused).not.toHaveProperty("refusedBy");
  });

  it("gives back the quota a request refused elsewhere took", async () => {
    const { call, quotas } = setup({
      ...WIDE,
      organization: { requestsPerMinute: 60, burst: 1, maxConcurrent: 1_000 },
    });
    expect((await call("alice")).allowed).toBe(true);
    expect((await call("alice")).allowed).toBe(false);
    expect(quotas.get("quota:user:org-1:alice|2026-10-17")).toBe(1);
  });

  it("gives back the quota when the caller releases for a failure on the app's side", async () => {
    const { gateway, quotas } = setup();
    const permit = await gateway.acquire({
      projectId: "env-a",
      identity: "session:env-a:alice",
      user: { userId: "alice" },
    });
    expect(permit.allowed).toBe(true);
    if (permit.allowed) permit.release({ refundQuota: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(quotas.get("quota:user:org-1:alice|2026-10-17")).toBe(0);
  });

  it("never spends a per-user quota for an API key", async () => {
    const { call, quotas } = setup();
    for (let index = 0; index < 10; index += 1) expect((await call(undefined)).allowed).toBe(true);
    expect(quotas.size).toBe(0);
  });
});

describe("per-tenant limits", () => {
  const TENANT_WIDE: SharedGatewayLimits = {
    ...WIDE,
    user: { requestsPerMinute: 60_000, burst: 1_000, dailyExecutions: 1_000 },
    tenant: { requestsPerMinute: 60_000, burst: 1_000, dailyExecutions: 3 },
  };

  function setup(
    defaults: SharedGatewayLimits = TENANT_WIDE,
    settings: Record<
      string,
      { requestsPerMinute: number | null; dailyExecutions: number | null }
    > = {},
    start = Date.UTC(2026, 10, 2, 12),
  ) {
    const clock = { now: start };
    const { store, quotas } = memoryStore();
    const reads: string[] = [];
    const gateway = createSharedGatewayLimiter({
      store,
      defaults,
      organizationOf: async (projectId) => (projectId === "env-b" ? "org-2" : "org-1"),
      policyOf: async () => undefined,
      tenantLimitsOf: async (projectId) => {
        reads.push(projectId);
        return settings[projectId];
      },
      now: () => new Date(clock.now),
    });
    const call = async (
      tenantKey: string | undefined,
      options: { projectId?: string; caller?: string; userId?: string } = {},
    ) => {
      const projectId = options.projectId ?? "env-a";
      const permit = await gateway.acquire({
        projectId,
        identity: `credential:${projectId}:${options.caller ?? "key"}`,
        ...(options.userId ? { user: { userId: options.userId } } : {}),
        ...(tenantKey === undefined ? {} : { tenantKey }),
      });
      if (permit.allowed) permit.release();
      return permit;
    };
    return { gateway, call, clock, quotas, reads };
  }

  it("refuses a noisy tenant past its daily quota while another tenant keeps working", async () => {
    const { call } = setup(TENANT_WIDE, {}, Date.UTC(2026, 10, 2, 22));
    for (let index = 0; index < 3; index += 1) expect((await call("acme")).allowed).toBe(true);
    expect(await call("acme")).toEqual({
      allowed: false,
      retryAfterSeconds: 7_200,
      refusedBy: "tenant-daily-quota",
    });
    expect((await call("globex")).allowed).toBe(true);
  });

  it("counts a tenant across every credential and user calling for it", async () => {
    const { call } = setup();
    await call("acme", { caller: "server-key" });
    await call("acme", { caller: "embed-user", userId: "alice" });
    await call("acme", { caller: "mcp-grant" });
    expect(await call("acme", { caller: "another-key" })).toMatchObject({
      allowed: false,
      refusedBy: "tenant-daily-quota",
    });
  });

  it("keys a tenant by project, so the same key elsewhere is another tenant", async () => {
    const { call, quotas } = setup();
    for (let index = 0; index < 3; index += 1) await call("acme");
    expect((await call("acme")).allowed).toBe(false);
    // Same organisation, another project; and another organisation.
    expect((await call("acme", { projectId: "env-c" })).allowed).toBe(true);
    expect((await call("acme", { projectId: "env-b" })).allowed).toBe(true);
    expect(quotas.get("quota:tenant:env-a:acme|2026-11-02")).toBe(3);
    expect(quotas.get("quota:tenant:env-b:acme|2026-11-02")).toBe(1);
  });

  it("applies a per-tenant rate and names it", async () => {
    const { call } = setup({
      ...TENANT_WIDE,
      tenant: { requestsPerMinute: 60, burst: 2, dailyExecutions: 1_000 },
    });
    expect((await call("acme")).allowed).toBe(true);
    expect((await call("acme")).allowed).toBe(true);
    expect(await call("acme")).toEqual({
      allowed: false,
      retryAfterSeconds: 1,
      refusedBy: "tenant-rate",
    });
    expect((await call("globex")).allowed).toBe(true);
  });

  it("uses a project's Customer access settings in place of the default", async () => {
    const { call } = setup(TENANT_WIDE, {
      "env-a": { requestsPerMinute: null, dailyExecutions: 5 },
    });
    for (let index = 0; index < 5; index += 1) expect((await call("acme")).allowed).toBe(true);
    expect((await call("acme")).allowed).toBe(false);
    // Another project keeps the default of 3.
    for (let index = 0; index < 3; index += 1) {
      expect((await call("acme", { projectId: "env-c" })).allowed).toBe(true);
    }
    expect((await call("acme", { projectId: "env-c" })).allowed).toBe(false);
  });

  it("caps a set rate's burst at a minute's worth", async () => {
    const { call } = setup(
      { ...TENANT_WIDE, tenant: { requestsPerMinute: 600, burst: 60, dailyExecutions: 1_000 } },
      { "env-a": { requestsPerMinute: 2, dailyExecutions: null } },
    );
    expect((await call("acme")).allowed).toBe(true);
    expect((await call("acme")).allowed).toBe(true);
    expect(await call("acme")).toMatchObject({ allowed: false, refusedBy: "tenant-rate" });
  });

  it("caches a project's settings and reads none for unscoped calls", async () => {
    const { call, clock, reads } = setup();
    await call(undefined);
    expect(reads).toEqual([]);
    await call("acme");
    await call("globex");
    expect(reads).toEqual(["env-a"]);
    clock.now += 61_000;
    await call("acme");
    expect(reads).toEqual(["env-a", "env-a"]);
  });

  it("gives back the tenant's quota when the shared limits refuse the request", async () => {
    const { call, quotas } = setup({
      ...TENANT_WIDE,
      organization: { requestsPerMinute: 60, burst: 1, maxConcurrent: 1_000 },
    });
    expect((await call("acme")).allowed).toBe(true);
    const refused = await call("acme");
    expect(refused.allowed).toBe(false);
    expect(refused).not.toHaveProperty("refusedBy");
    expect(quotas.get("quota:tenant:env-a:acme|2026-11-02")).toBe(1);
  });

  it("gives back the user's and tenant's quotas for a failure on the app's side", async () => {
    const { gateway, quotas } = setup();
    const permit = await gateway.acquire({
      projectId: "env-a",
      identity: "session:env-a:alice",
      user: { userId: "alice" },
      tenantKey: "acme",
    });
    expect(permit.allowed).toBe(true);
    if (permit.allowed) permit.release({ refundQuota: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(quotas.get("quota:user:org-1:alice|2026-11-02")).toBe(0);
    expect(quotas.get("quota:tenant:env-a:acme|2026-11-02")).toBe(0);
  });

  it("names the user's quota when the user's and the tenant's are both spent", async () => {
    const { call } = setup({
      ...TENANT_WIDE,
      user: { requestsPerMinute: 60_000, burst: 1_000, dailyExecutions: 3 },
    });
    for (let index = 0; index < 3; index += 1) await call("acme", { userId: "alice" });
    expect(await call("acme", { userId: "alice" })).toMatchObject({
      refusedBy: "user-daily-quota",
    });
  });
});
