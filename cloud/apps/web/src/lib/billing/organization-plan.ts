import { eq } from "drizzle-orm";

import { db } from "@/db";
import { organizationSubscriptions } from "@/db/schema";
import { PLAN_CATALOG, type OrganizationPlan, type PlanAllowances } from "./plan-catalog";
import { effectivePlan } from "@/ee/billing/subscription-state";
import { instancePlan } from "@/lib/entitlements/instance-plan";
import { cloudPlan, type Plan } from "@/lib/entitlements/plans";

export type OrganizationPlanAssignment = {
  readonly plan: OrganizationPlan;
  /** The plan its entitlements come from (`organization-entitlements.ts`). */
  readonly tier: Plan;
  readonly allowances: PlanAllowances;
  /** When the trial ends, on `beta` only; null on a paid plan or with no end date. */
  readonly trialEndsAt: Date | null;
};

/**
 * The plan an organisation is on and what it includes. The assignment lives on
 * `organization_subscription`, kept in step with Stripe by the webhook;
 * an organisation without a row is on the default plan, and a lapsed
 * subscription reads as the default plan (`effectivePlan`).
 *
 * On a self-hosted instance (decision 0034) every organisation is on
 * `self_hosted`, whatever is stored, and nothing is read.
 */
export async function readOrganizationPlan(
  organizationId: string,
  now: Date = new Date(),
): Promise<OrganizationPlanAssignment> {
  const selfHosted = instancePlan(process.env, now);
  if (selfHosted) {
    return {
      plan: "self_hosted",
      tier: selfHosted,
      allowances: PLAN_CATALOG.self_hosted,
      trialEndsAt: null,
    };
  }
  const [row] = await db
    .select({
      plan: organizationSubscriptions.plan,
      stripeSubscriptionId: organizationSubscriptions.stripeSubscriptionId,
      status: organizationSubscriptions.status,
      pastDueSince: organizationSubscriptions.pastDueSince,
      trialEndsAt: organizationSubscriptions.trialEndsAt,
    })
    .from(organizationSubscriptions)
    .where(eq(organizationSubscriptions.organizationId, organizationId))
    .limit(1);
  const plan = effectivePlan(row, now);
  return {
    plan,
    tier: cloudPlan(plan),
    allowances: PLAN_CATALOG[plan],
    trialEndsAt: plan === "beta" ? (row?.trialEndsAt ?? null) : null,
  };
}
