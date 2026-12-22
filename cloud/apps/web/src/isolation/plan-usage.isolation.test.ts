import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The month's execution counter beside the ledger, and the plan's execution
 * allowance with soft paid limits (`overage: "serve"`) reading it, on a
 * migrated Postgres. Plans are assigned the way billing stores them, on
 * `organization_subscription`.
 */

import { db } from "@/db";
import { organizationExecutionMonths, organizationSubscriptions } from "@/db/schema";
import { createExecutionAllowance } from "@/lib/limits/execution-allowance";
import {
  billableUsageTotal,
  insertBillableUsage,
  ledgerExecutionsAtMost,
  monthExecutions,
  organizationExecutionMonth,
} from "@/lib/usage-metering/store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let build: SeededOrganisation;
let beta: SeededOrganisation;
let lapsed: SeededOrganisation;
let grace: SeededOrganisation;

const DAY_MS = 86_400_000;
const NOW = new Date();
const MONTH_START = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), 1));
const MONTH_END = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() + 1, 1));
const MONTH = MONTH_START.toISOString().slice(0, 10);

/** A fresh allowance each time, so nothing is served from another test's cache. */
const allowance = () =>
  createExecutionAllowance({ overage: "serve", onReadFailed: () => undefined });

/** The gateway's admission: the plan's refusal for one more execution, or null. */
async function admit(projectId: string) {
  return (await allowance().check({ projectId })).refusal;
}

/** The plan the gateway admitted the project under, as the recorder passes it on. */
async function planFor(projectId: string) {
  const fresh = allowance();
  await fresh.check({ projectId });
  return fresh.billablePlan(projectId);
}

/** One billable execution, counted under the plan the gateway resolves, as the recorder does. */
async function serve(projectId: string, options: { withPlan?: boolean } = {}) {
  const plan = options.withPlan === false ? undefined : await planFor(projectId);
  return insertBillableUsage({
    requestId: randomUUID(),
    traceId: "f".repeat(32),
    projectId,
    transport: "rest",
    completedAt: new Date(),
    ...(plan ? { plan } : {}),
  });
}

async function setMonth(organizationId: string, executions: number) {
  await db
    .insert(organizationExecutionMonths)
    .values({ organizationId, month: MONTH, executions })
    .onConflictDoUpdate({
      target: [organizationExecutionMonths.organizationId, organizationExecutionMonths.month],
      set: { executions },
    });
}

beforeAll(async () => {
  await purgeIsolationRows();
  build = await seedOrganisation("plan-usage-build");
  beta = await seedOrganisation("plan-usage-beta");
  lapsed = await seedOrganisation("plan-usage-lapsed");
  grace = await seedOrganisation("plan-usage-grace");
  const stripe = (organizationId: string, suffix: string) => ({
    organizationId,
    plan: "starter" as const,
    stripeCustomerId: `cus_g07_${suffix}_${randomUUID()}`,
    stripeSubscriptionId: `sub_g07_${suffix}_${randomUUID()}`,
  });
  await db.insert(organizationSubscriptions).values([
    { ...stripe(build.organizationId, "build"), status: "active" },
    {
      ...stripe(lapsed.organizationId, "lapsed"),
      status: "past_due",
      pastDueSince: new Date(Date.now() - 15 * DAY_MS),
    },
    {
      ...stripe(grace.organizationId, "grace"),
      status: "past_due",
      pastDueSince: new Date(Date.now() - 3 * DAY_MS),
    },
  ]);
});

afterAll(async () => {
  await db
    .delete(organizationSubscriptions)
    .where(
      inArray(organizationSubscriptions.organizationId, [
        build.organizationId,
        lapsed.organizationId,
        grace.organizationId,
      ]),
    );
  await purgeIsolationRows();
});

describe("organisation execution month", () => {
  it("counts each new ledger row once, and never a duplicate delivery", async () => {
    const first = {
      requestId: randomUUID(),
      traceId: "f".repeat(32),
      projectId: beta.production.id,
      transport: "rest" as const,
      completedAt: new Date(),
      plan: { plan: "beta" as const, includedExecutions: null },
    };
    await expect(insertBillableUsage(first)).resolves.toEqual({
      organizationId: beta.organizationId,
      month: MONTH,
      plan: "beta",
      executions: 1,
      overageExecutions: 0,
    });
    // A replay of the same request id is acknowledged, not counted again.
    await expect(insertBillableUsage(first)).resolves.toBeUndefined();
    const results = await Promise.all(Array.from({ length: 8 }, () => serve(beta.staging.id)));
    // Each concurrent write saw its own value of the counter.
    expect(results.map((result) => result?.executions).sort((a, b) => a! - b!)).toEqual([
      2, 3, 4, 5, 6, 7, 8, 9,
    ]);
    expect(await organizationExecutionMonth(beta.organizationId, MONTH)).toEqual({
      executions: 9,
      overageExecutions: 0,
      includedExecutions: null,
    });
    // The counter matches the ledger it is kept beside.
    expect(await billableUsageTotal(beta.organizationId, MONTH_START, MONTH_END)).toBe(9n);
  });

  it("meters and caps an organisation on a Stripe-backed Build subscription", async () => {
    await expect(planFor(build.production.id)).resolves.toEqual({
      plan: "starter",
      includedExecutions: 1_000_000,
    });
    await setMonth(build.organizationId, 999_999);
    await expect(serve(build.production.id)).resolves.toMatchObject({
      plan: "starter",
      executions: 1_000_000,
      overageExecutions: 0,
    });
    await expect(serve(build.production.id)).resolves.toMatchObject({
      executions: 1_000_001,
      overageExecutions: 1,
    });
    // Past the allowance it is still admitted.
    await expect(admit(build.staging.id)).resolves.toBeNull();
    expect(await organizationExecutionMonth(build.organizationId, MONTH)).toEqual({
      executions: 1_000_001,
      overageExecutions: 1,
      includedExecutions: 1_000_000,
    });

    // The execution that reaches the cap is served; the next is refused.
    await db
      .update(organizationExecutionMonths)
      .set({ executions: 9_999_999 })
      .where(
        and(
          eq(organizationExecutionMonths.organizationId, build.organizationId),
          eq(organizationExecutionMonths.month, MONTH),
        ),
      );
    await expect(admit(build.production.id)).resolves.toBeNull();
    await expect(serve(build.production.id)).resolves.toMatchObject({ executions: 10_000_000 });
    await expect(admit(build.production.id)).resolves.toMatchObject({
      code: "HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED",
      plan: "starter",
    });
  });

  it("counts against the month's last allowance when the plan couldn't be read", async () => {
    const before = await organizationExecutionMonth(build.organizationId, MONTH);
    await expect(serve(build.production.id, { withPlan: false })).resolves.toMatchObject({
      plan: null,
      executions: before.executions + 1,
      overageExecutions: before.overageExecutions + 1,
    });
    expect((await organizationExecutionMonth(build.organizationId, MONTH)).includedExecutions).toBe(
      1_000_000,
    );
  });

  it("reads a subscription past due beyond 14 days as the trial, never soft", async () => {
    await expect(planFor(lapsed.production.id)).resolves.toEqual({
      plan: "beta",
      includedExecutions: null,
    });
    // The trial counts the ledger, not the month: a big month is no refusal.
    await setMonth(lapsed.organizationId, 50_000_000);
    await expect(admit(lapsed.production.id)).resolves.toBeNull();
    await expect(serve(lapsed.production.id)).resolves.toMatchObject({
      plan: "beta",
      executions: 50_000_001,
      overageExecutions: 0,
    });
    expect(
      (await organizationExecutionMonth(lapsed.organizationId, MONTH)).includedExecutions,
    ).toBeNull();

    // Within the grace period the paid plan, and its cap, still apply.
    await expect(planFor(grace.production.id)).resolves.toEqual({
      plan: "starter",
      includedExecutions: 1_000_000,
    });
    await setMonth(grace.organizationId, 10_000_000);
    await expect(admit(grace.production.id)).resolves.toMatchObject({
      code: "HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED",
    });
  });

  it("still stops the trial hard at 100,000 executions in total", async () => {
    // Ledger rows from long ago count: the trial's total has no window.
    await db.execute(sql`
      INSERT INTO usage_meter_event
        (request_id, trace_id, organization_id, project_id, transport, completed_at)
      SELECT 'g07-trial-' || n, ${"f".repeat(32)}, ${lapsed.organizationId},
        ${lapsed.production.id}, 'rest', now() - interval '400 days'
      FROM generate_series(1, 100000) AS n
    `);
    await expect(admit(lapsed.production.id)).resolves.toMatchObject({
      code: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
      plan: "beta",
      resetsAt: null,
    });
    // Counted only as far as the allowance.
    expect(await ledgerExecutionsAtMost(lapsed.organizationId, 100_000)).toBe(100_000);
  });

  it("reads each month, and admits an unknown project", async () => {
    expect(await monthExecutions(beta.organizationId, MONTH)).toBe(9);
    expect(await monthExecutions(beta.organizationId, "1999-01-01")).toBe(0);
    await expect(admit("no-such-project")).resolves.toBeNull();
  });
});
