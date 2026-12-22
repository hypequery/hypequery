/**
 * Which deployment this is (decision 0034 §2). `HYPEQUERY_CLOUD_REGION` marks
 * our hosted deployment and is set nowhere else; everything else is a
 * self-hosted instance whose plan comes from `HYPEQUERY_EE_LICENSE_KEY`.
 *
 * Reads `process.env` directly so middleware can use it. The values are
 * validated at boot by `parseServerEnvironment`.
 *
 * This and plan resolution are the only readers of the marker: a feature asks
 * for an entitlement instead.
 */

import { hasEntitlement, type Entitlement } from "./entitlements";
import { cloudPlan, selfHostedPlan, type CloudOrganizationPlan, type Plan } from "./plans";
import type { SelfHostedPlan } from "./plans";

type Environment = Readonly<Record<string, string | undefined>>;

export const CLOUD_REGION_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

export function cloudRegion(environment: Environment = process.env): string | null {
  return environment.HYPEQUERY_CLOUD_REGION?.trim() || null;
}

/** Whether this is our hosted deployment. */
export function isHostedCloud(environment: Environment = process.env): boolean {
  return cloudRegion(environment) !== null;
}

export function licenseKey(environment: Environment = process.env): string | undefined {
  return environment.HYPEQUERY_EE_LICENSE_KEY?.trim() || undefined;
}

/** A self-hosted instance's plan; null in our hosted deployment, where plans are per organisation. */
export function instancePlan(environment: Environment = process.env): SelfHostedPlan | null {
  return isHostedCloud(environment) ? null : selfHostedPlan(licenseKey(environment));
}

/** The plan an organisation's entitlements come from. */
export function planOf(
  organizationPlan: CloudOrganizationPlan,
  environment: Environment = process.env,
): Plan {
  return instancePlan(environment) ?? cloudPlan(organizationPlan);
}

/**
 * Whether the deployment has an entitlement that doesn't depend on the
 * organisation: everything self-hosted (one plan per instance), and in our
 * hosted deployment what every hosted plan includes.
 */
export function instanceHasEntitlement(
  entitlement: Entitlement,
  environment: Environment = process.env,
): boolean {
  return hasEntitlement(instancePlan(environment) ?? "cloud:beta", entitlement);
}
