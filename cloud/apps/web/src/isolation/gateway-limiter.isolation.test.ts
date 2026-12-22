import { eq, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * The shared gateway limiter against a real Postgres. Several limiter
 * instances share one store, standing in for gateway instances on Vercel, and
 * nothing is stubbed but the clock.
 */

import { db } from "@/db";
import {
  gatewayConcurrency,
  gatewayDailyQuotas,
  gatewayRateBuckets,
  organizationGatewayLimits,
} from "@/db/schema";
import type { SharedGatewayLimits } from "@/lib/config/shared-gateway-limits";
import { createCloudGatewayExecutionLimiter } from "@/lib/limits/execution-limiter";
import { postgresGatewayLimiterStore } from "@/lib/limits/limiter-store";
import { createSharedGatewayLimiter } from "@/lib/limits/shared-limiter";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

const LIMITS: SharedGatewayLimits = {
  identity: { requestsPerMinute: 60, burst: 3, maxConcurrent: 2 },
  project: { requestsPerMinute: 600, burst: 100 },
  organization: { requestsPerMinute: 600, burst: 100, maxConcurrent: 5 },
  user: { requestsPerMinute: 600, burst: 100, dailyExecutions: 1_000 },
  tenant: { requestsPerMinute: 600, burst: 100, dailyExecutions: 1_000 },
};

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let clock: Date;
let run = 0;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("limiter-acme");
  globex = await seedOrganisation("limiter-globex");
});

afterAll(async () => {
  await purgeIsolationRows();
});

beforeEach(async () => {
  run += 1;
  // Each test starts an hour after the last, so leases a test deliberately
  // leaves behind have expired before the next one runs.
  clock = new Date(Date.UTC(2026, 8, 29, 12) + run * 60 * 60 * 1_000);
});

/** One gateway instance. Each shares the same Postgres store. */
function instance(defaults: SharedGatewayLimits = LIMITS) {
  return createSharedGatewayLimiter({ defaults, now: () => clock });
}

/** A fresh identity per test, so buckets never carry over between tests. */
function scope(organisation: SeededOrganisation, name = "caller") {
  return {
    projectId: organisation.production.id,
    identity: `credential:${organisation.production.id}:${name}-${run}`,
  };
}

describe("shared gateway limiter", () => {
  it("applies organization overrides across gateway instances", async () => {
    await db.insert(organizationGatewayLimits).values({
      organizationId: acme.organizationId,
      plan: "beta",
      limits: { organization: { maxConcurrent: 8 } },
    });
    const constrained = {
      ...LIMITS,
      identity: { requestsPerMinute: 6_000, burst: 100, maxConcurrent: 100 },
      project: { requestsPerMinute: 6_000, burst: 100 },
      organization: { requestsPerMinute: 6_000, burst: 100, maxConcurrent: 20 },
    };
    const [a, b] = [instance(constrained), instance(constrained)];
    const permits = await Promise.all(
      Array.from({ length: 9 }, (_, index) =>
        (index % 2 ? a : b).acquire(scope(acme, `override-${index}`)),
      ),
    );
    expect(permits.filter((permit) => permit.allowed)).toHaveLength(8);
    expect(permits.filter((permit) => !permit.allowed)).toHaveLength(1);
    for (const permit of permits) if (permit.allowed) permit.release();
    await db
      .delete(organizationGatewayLimits)
      .where(eq(organizationGatewayLimits.organizationId, acme.organizationId));
  });

  it("holds one identity's rate across gateway instances", async () => {
    const [a, b, c] = [instance(), instance(), instance()];
    const caller = scope(acme);

    // Burst of 3, then 1 a second: the fourth request is refused wherever it lands.
    for (const gateway of [a, b, c]) {
      const permit = await gateway.acquire(caller);
      expect(permit.allowed).toBe(true);
      if (permit.allowed) permit.release();
    }
    const refused = await b.acquire(caller);
    expect(refused).toEqual({ allowed: false, retryAfterSeconds: 1 });

    clock = new Date(clock.getTime() + 1_000);
    expect((await c.acquire(caller)).allowed).toBe(true);
  });

  it("never admits more concurrent requests than the limit, even when they race", async () => {
    const gateways = Array.from({ length: 6 }, () =>
      instance({
        ...LIMITS,
        identity: { requestsPerMinute: 6_000, burst: 100, maxConcurrent: 2 },
        // Room for all six. A caller that wins its own slot but loses the race for an
        // organisation's is refused, so a tighter limit would sometimes admit fewer than two.
        organization: { ...LIMITS.organization, maxConcurrent: 6 },
      }),
    );
    const caller = scope(acme, "racer");

    const permits = await Promise.all(gateways.map((gateway) => gateway.acquire(caller)));
    expect(permits.filter((permit) => permit.allowed)).toHaveLength(2);

    for (const permit of permits) if (permit.allowed) permit.release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await gateways[0]!.acquire(caller)).allowed).toBe(true);
  });

  it("bounds an organisation's concurrency across all its callers", async () => {
    const gateway = instance();
    const held = [];
    for (let caller = 0; caller < 5; caller += 1) {
      const permit = await gateway.acquire(scope(acme, `busy-${caller}`));
      expect(permit.allowed).toBe(true);
      held.push(permit);
    }
    expect((await gateway.acquire(scope(acme, "busy-6"))).allowed).toBe(false);
    // Another organisation is unaffected.
    expect((await gateway.acquire(scope(globex, "busy-6"))).allowed).toBe(true);
    for (const permit of held) if (permit.allowed) permit.release();
  });

  it("frees a slot whose gateway instance died once its lease expires", async () => {
    const gateway = instance();
    const caller = scope(acme, "crashed");
    await gateway.acquire(caller);
    await gateway.acquire(caller);
    clock = new Date(clock.getTime() + 2_000);
    expect((await gateway.acquire(caller)).allowed).toBe(false);

    // Neither permit is released: the instance holding them is gone.
    clock = new Date(clock.getTime() + 60_000);
    expect((await gateway.acquire(caller)).allowed).toBe(true);
  });

  it("gives back the rate a refused request took", async () => {
    const gateway = instance();
    const caller = scope(acme, "refunded");
    const first = await gateway.acquire(caller);
    const second = await gateway.acquire(caller);
    // Refused for concurrency, not rate: it must not use up the third burst slot.
    expect((await gateway.acquire(caller)).allowed).toBe(false);
    if (first.allowed) first.release();
    if (second.allowed) second.release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await gateway.acquire(caller)).allowed).toBe(true);
  });

  it("applies an organisation's stored override", async () => {
    await db
      .insert(organizationGatewayLimits)
      .values({
        organizationId: globex.organizationId,
        limits: { identity: { burst: 1 } },
      })
      .onConflictDoUpdate({
        target: organizationGatewayLimits.organizationId,
        set: { limits: { identity: { burst: 1 } } },
      });
    const gateway = instance();
    const caller = scope(globex, "overridden");

    const first = await gateway.acquire(caller);
    expect(first.allowed).toBe(true);
    if (first.allowed) first.release();
    expect((await gateway.acquire(caller)).allowed).toBe(false);
    await db
      .delete(organizationGatewayLimits)
      .where(eq(organizationGatewayLimits.organizationId, globex.organizationId));
  });

  describe("per-user MCP limits", () => {
    const quotaLimits: SharedGatewayLimits = {
      identity: { requestsPerMinute: 6_000, burst: 100, maxConcurrent: 100 },
      project: { requestsPerMinute: 6_000, burst: 100 },
      organization: { requestsPerMinute: 6_000, burst: 100, maxConcurrent: 100 },
      user: { requestsPerMinute: 6_000, burst: 100, dailyExecutions: 3 },
      tenant: { requestsPerMinute: 6_000, burst: 100, dailyExecutions: 1_000 },
    };

    function userScope(organisation: SeededOrganisation, userId: string) {
      return {
        projectId: organisation.production.id,
        identity: `session:${organisation.production.id}:${userId}-${run}`,
        user: { userId: `${userId}-${run}` },
      };
    }

    async function admit(
      gateway: ReturnType<typeof instance>,
      caller: ReturnType<typeof userScope>,
    ) {
      const permit = await gateway.acquire(caller);
      if (permit.allowed) permit.release();
      return permit;
    }

    it("holds one user's daily quota across instances, without blocking another user", async () => {
      const gateways = Array.from({ length: 5 }, () => instance(quotaLimits));
      const alice = userScope(acme, "alice");
      // Five racing calls on five instances: exactly the quota of three get in.
      const permits = await Promise.all(gateways.map((gateway) => admit(gateway, alice)));
      expect(permits.filter((permit) => permit.allowed)).toHaveLength(3);
      const refused = permits.find((permit) => !permit.allowed);
      expect(refused).toMatchObject({ allowed: false, refusedBy: "user-daily-quota" });

      expect((await admit(gateways[0]!, userScope(acme, "bob"))).allowed).toBe(true);
      // The same user id in another organisation has a quota of its own.
      expect((await admit(gateways[1]!, userScope(globex, "alice"))).allowed).toBe(true);

      // Tomorrow (UTC), the quota starts again.
      clock = new Date(clock.getTime() + 24 * 60 * 60 * 1_000);
      expect((await admit(gateways[2]!, alice)).allowed).toBe(true);
    });

    it("gives back the quota of a request the organisation refused", async () => {
      const gateway = instance({
        ...quotaLimits,
        organization: { requestsPerMinute: 60, burst: 1, maxConcurrent: 100 },
      });
      const carol = userScope(globex, "carol");
      expect((await admit(gateway, carol)).allowed).toBe(true);
      const refused = await admit(gateway, carol);
      expect(refused.allowed).toBe(false);
      expect(refused).not.toHaveProperty("refusedBy");

      const [row] = await db
        .select({ count: gatewayDailyQuotas.count })
        .from(gatewayDailyQuotas)
        .where(
          eq(gatewayDailyQuotas.key, `quota:user:${globex.organizationId}:${carol.user.userId}`),
        );
      expect(row?.count).toBe(1);
    });
  });

  it("falls back to process-local limits, never unlimited, when the store fails", async () => {
    const events: unknown[] = [];
    const gateway = createSharedGatewayLimiter({
      defaults: LIMITS,
      now: () => clock,
      store: {
        ...postgresGatewayLimiterStore,
        consumeRate: async () => {
          throw new Error("connection refused");
        },
      },
      fallback: createCloudGatewayExecutionLimiter({
        maxConcurrentGlobal: 10,
        maxConcurrentPerIdentity: 1,
        maxRequestsPerWindow: 100,
        windowMs: 60_000,
      }),
      onStoreUnavailable: (event) => events.push(event),
    });
    const caller = scope(acme, "outage");

    expect((await gateway.acquire(caller)).allowed).toBe(true);
    expect((await gateway.acquire(caller)).allowed).toBe(false);
    expect(events).toEqual([
      { event: "gateway_limiter_store_unavailable", fallback: "process-local" },
    ]);
  });
});

afterAll(async () => {
  // Bucket keys name the seeded projects and organisations.
  for (const organisation of [acme, globex]) {
    for (const id of [organisation.organizationId, organisation.production.id]) {
      await db.delete(gatewayRateBuckets).where(like(gatewayRateBuckets.key, `%${id}%`));
      await db.delete(gatewayConcurrency).where(like(gatewayConcurrency.key, `%${id}%`));
      await db.delete(gatewayDailyQuotas).where(like(gatewayDailyQuotas.key, `%${id}%`));
    }
  }
});
