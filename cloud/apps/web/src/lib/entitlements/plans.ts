/**
 * Plans (decision 0034 §2). Our hosted deployment has one commercial plan per
 * organisation (`lib/billing/plan-catalog.ts`). Every other install is
 * self-hosted and has one plan for the whole instance, set by its licence key.
 *
 * Pure, with no server imports: the browser may read it.
 */

export const SELF_HOSTED_PLANS = ["oss", "self-hosted:pro", "self-hosted:enterprise"] as const;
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
  "self-hosted:pro": "Pro (self-hosted)",
  "self-hosted:enterprise": "Enterprise (self-hosted)",
};

export function cloudPlan(plan: CloudOrganizationPlan): CloudPlan {
  return `cloud:${plan}`;
}

export function isCloudPlan(plan: Plan): plan is CloudPlan {
  return plan.startsWith("cloud:");
}

export function isSelfHostedPlan(plan: Plan): plan is SelfHostedPlan {
  return !isCloudPlan(plan);
}

/**
 * A licence key names its plan by prefix. Nothing is verified: the licence
 * agreement and instance telemetry do the enforcing (0034 §5).
 */
export const LICENSE_KEY_PLANS = [
  ["hq_ee_", "self-hosted:enterprise"],
  ["hq_pro_", "self-hosted:pro"],
] as const satisfies readonly (readonly [string, SelfHostedPlan])[];

/** The plan a licence key names; null when the key names none. */
export function planOfLicenseKey(key: string): SelfHostedPlan | null {
  for (const [prefix, plan] of LICENSE_KEY_PLANS) {
    if (key.startsWith(prefix) && key.length > prefix.length) return plan;
  }
  return null;
}

/** A self-hosted instance's plan: `oss` without a recognised licence key. */
export function selfHostedPlan(licenseKey: string | undefined): SelfHostedPlan {
  return (licenseKey && planOfLicenseKey(licenseKey)) || "oss";
}
