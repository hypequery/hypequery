import { and, eq, like } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Per-tenant limits in the shared gateway limiter, against a real
 * Postgres. The limits come from where production reads them (Customer access
 * settings in `embed_settings`, operator overrides in
 * `organization_gateway_limit`); only the clock is stubbed.
 */

import { db } from "@/db";
import {
  auditEvents,
  gatewayConcurrency,
  gatewayDailyQuotas,
  gatewayRateBuckets,
  organizationGatewayLimits,
} from "@/db/schema";
import type { SharedGatewayLimits } from "@/lib/config/shared-gateway-limits";
import { readTenantLimits, saveTenantLimits } from "@/lib/embed-settings/tenant-limits";
import { createSharedGatewayLimiter } from "@/lib/limits/shared-limiter";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

/** Generous everywhere but the tenant, so only the tenant's limits bind. */
const LIMITS: SharedGatewayLimits = {
  identity: { requestsPerMinute: 6_000, burst: 100, maxConcurrent: 100 },
  project: { requestsPerMinute: 6_000, burst: 100 },
  organization: { requestsPerMinute: 6_000, burst: 100, maxConcurrent: 100 },
  user: { requestsPerMinute: 6_000, burst: 100, dailyExecutions: 1_000 },
  tenant: { requestsPerMinute: 6_000, burst: 100, dailyExecutions: 20 },
};

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let clock: Date;
let run = 0;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("tenant-limits-acme");
  globex = await seedOrganisation("tenant-limits-globex");
});

afterAll(async () => {
  for (const organisation of [acme, globex]) {
    for (const id of [organisation.organizationId, organisation.production.id]) {
      await db.delete(gatewayRateBuckets).where(like(gatewayRateBuckets.key, `%${id}%`));
      await db.delete(gatewayConcurrency).where(like(gatewayConcurrency.key, `%${id}%`));
      await db.delete(gatewayDailyQuotas).where(like(gatewayDailyQuotas.key, `%${id}%`));
    }
  }
  await purgeIsolationRows();
});

beforeEach(async () => {
  run += 1;
  // A day apart, so each test starts with fresh daily quotas.
  clock = new Date(Date.UTC(2026, 10, 2, 12) + run * 24 * 60 * 60 * 1_000);
  for (const organisation of [acme, globex]) {
    await saveTenantLimits(
      organisation.production.id,
      { requestsPerMinute: null, dailyExecutions: null, chatTokensPerMonth: null },
      organisation.ownerId,
    );
  }
});

/** One gateway instance; each reads the same Postgres. */
function instance(defaults: SharedGatewayLimits = LIMITS) {
  return createSharedGatewayLimiter({ defaults, now: () => clock });
}

/** One call for a tenant through its own credential, released at once. */
async function call(
  gateway: ReturnType<typeof instance>,
  organisation: SeededOrganisation,
  tenantKey: string,
  caller = "server-key",
) {
  const permit = await gateway.acquire({
    projectId: organisation.production.id,
    identity: `credential:${organisation.production.id}:${caller}-${run}`,
    tenantKey,
  });
  if (permit.allowed) permit.release();
  return permit;
}

describe("per-tenant gateway limits", () => {
  it("refuses one noisy tenant while another in the same project keeps working", async () => {
    await saveTenantLimits(
      acme.production.id,
      { requestsPerMinute: null, dailyExecutions: 3, chatTokensPerMonth: null },
      acme.ownerId,
    );
    const gateways = Array.from({ length: 5 }, () => instance());

    // Five racing calls on five instances, through different credentials:
    // exactly the tenant's quota of three get in.
    const permits = await Promise.all(
      gateways.map((gateway, index) => call(gateway, acme, "noisy", `key-${index}`)),
    );
    expect(permits.filter((permit) => permit.allowed)).toHaveLength(3);
    expect(permits.find((permit) => !permit.allowed)).toMatchObject({
      allowed: false,
      refusedBy: "tenant-daily-quota",
    });

    // The project's other tenant, on the same credential, still has its
    // whole quota of its own.
    for (let index = 0; index < 3; index += 1) {
      expect((await call(gateways[index]!, acme, "quiet", "key-0")).allowed).toBe(true);
    }
    // Tomorrow (UTC), the noisy tenant starts again.
    clock = new Date(clock.getTime() + 24 * 60 * 60 * 1_000);
    expect((await call(gateways[0]!, acme, "noisy")).allowed).toBe(true);
  });

  it("applies a tenant rate from Customer access and names it", async () => {
    await saveTenantLimits(
      acme.production.id,
      { requestsPerMinute: 2, dailyExecutions: null, chatTokensPerMonth: null },
      acme.ownerId,
    );
    const gateway = instance();
    expect((await call(gateway, acme, "bursty")).allowed).toBe(true);
    expect((await call(gateway, acme, "bursty")).allowed).toBe(true);
    expect(await call(gateway, acme, "bursty")).toMatchObject({
      allowed: false,
      refusedBy: "tenant-rate",
    });
    expect((await call(gateway, acme, "steady")).allowed).toBe(true);
  });

  it("never lets one organisation's tenant limits affect another's", async () => {
    // Acme is strict; Globex keeps the default (20) for the same tenant key.
    await saveTenantLimits(
      acme.production.id,
      { requestsPerMinute: null, dailyExecutions: 1, chatTokensPerMonth: null },
      acme.ownerId,
    );
    const gateway = instance();
    expect((await call(gateway, acme, "shared-key")).allowed).toBe(true);
    expect((await call(gateway, acme, "shared-key")).allowed).toBe(false);
    for (let index = 0; index < 5; index += 1) {
      expect((await call(gateway, globex, "shared-key")).allowed).toBe(true);
    }

    // Globex spending its own quota for that key leaves Acme's count alone.
    const counts = await db
      .select({ key: gatewayDailyQuotas.key, count: gatewayDailyQuotas.count })
      .from(gatewayDailyQuotas)
      .where(like(gatewayDailyQuotas.key, "quota:tenant:%:shared-key"));
    const byProject = new Map(counts.map((row) => [row.key, row.count]));
    expect(byProject.get(`quota:tenant:${acme.production.id}:shared-key`)).toBe(1);
    expect(byProject.get(`quota:tenant:${globex.production.id}:shared-key`)).toBe(5);
  });

  it("applies an operator's per-tenant default to its organisation only", async () => {
    await db.insert(organizationGatewayLimits).values({
      organizationId: globex.organizationId,
      limits: { tenant: { dailyExecutions: 2 } },
    });
    try {
      const gateway = instance();
      expect((await call(gateway, globex, "capped")).allowed).toBe(true);
      expect((await call(gateway, globex, "capped")).allowed).toBe(true);
      expect(await call(gateway, globex, "capped")).toMatchObject({
        refusedBy: "tenant-daily-quota",
      });
      for (let index = 0; index < 3; index += 1) {
        expect((await call(gateway, acme, "capped")).allowed).toBe(true);
      }
    } finally {
      await db
        .delete(organizationGatewayLimits)
        .where(eq(organizationGatewayLimits.organizationId, globex.organizationId));
    }
  });

  it("audits a change in the project's own organisation", async () => {
    await saveTenantLimits(
      acme.production.id,
      { requestsPerMinute: 120, dailyExecutions: 5_000, chatTokensPerMonth: null },
      acme.ownerId,
    );
    expect(await readTenantLimits(acme.production.id)).toEqual({
      requestsPerMinute: 120,
      dailyExecutions: 5_000,
      chatTokensPerMonth: null,
    });
    expect(await readTenantLimits(globex.production.id)).toEqual({
      requestsPerMinute: null,
      dailyExecutions: null,
      chatTokensPerMonth: null,
    });

    const events = await db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.action, "customer_access.tenant_limits_changed"),
          eq(auditEvents.targetId, acme.production.id),
        ),
      );
    const latest = events.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    expect(latest).toMatchObject({
      organizationId: acme.organizationId,
      actorUserId: acme.ownerId,
      metadata: {
        requestsPerMinute: 120,
        dailyExecutions: 5_000,
        previousRequestsPerMinute: null,
        previousDailyExecutions: null,
      },
    });
    const leaked = await db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.organizationId, globex.organizationId),
          eq(auditEvents.targetId, acme.production.id),
        ),
      );
    expect(leaked).toEqual([]);
  });

  it("refuses a value outside 1 to 1,000,000 at the database", async () => {
    await expect(
      saveTenantLimits(
        acme.production.id,
        { requestsPerMinute: 0, dailyExecutions: null, chatTokensPerMonth: null },
        acme.ownerId,
      ),
    ).rejects.toThrow();
    await expect(
      saveTenantLimits(
        acme.production.id,
        { requestsPerMinute: null, dailyExecutions: null, chatTokensPerMonth: 1_000_000_001 },
        acme.ownerId,
      ),
    ).rejects.toThrow();
  });
});
