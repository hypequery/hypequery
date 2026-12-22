/**
 * Plans (decision 0034 §2). Our hosted deployment has one commercial plan per
 * organisation (`lib/billing/plan-catalog.ts`). Every other install is
 * self-hosted and has one plan for the whole instance: open source, or
 * enterprise with a licence key (`license.ts`).
 *
 * Pure, with no server imports: the browser may read it.
 */

export const SELF_HOSTED_PLANS = ["oss", "self-hosted:enterprise"] as const;
export type SelfHostedPlan = (typeof SELF_HOSTED_PLANS)[number];

/**
 * The commercial plans an organisation can be on in our hosted deployment.
 * Their allowances are in `lib/billing/plan-catalog.ts`.
 */
export const CLOUD_ORGANIZATION_PLANS = ["beta", "starter", "pro"] as const;
export type CloudOrganizationPlan = (typeof CLOUD_ORGANIZATION_PLANS)[number];
export type CloudPlan = `cloud:${CloudOrganizationPlan}`;

export type Plan = CloudPlan | SelfHostedPlan;

export const PLAN_LABELS: Readonly<Record<Plan, string>> = {
  "cloud:beta": "Trial",
  "cloud:starter": "Build",
  "cloud:pro": "Scale",
  oss: "Open source",
  "self-hosted:enterprise": "Enterprise (self-hosted)",
};

export function cloudPlan(plan: CloudOrganizationPlan): CloudPlan {
  return `cloud:${plan}`;
}
