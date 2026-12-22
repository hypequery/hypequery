/**
 * Which deployment this is (decision 0034 §2). `HYPEQUERY_CLOUD_REGION` marks
 * our hosted deployment and is set nowhere else; everything else is a
 * self-hosted instance, whose plan is in `instance-plan.ts`.
 *
 * Reads `process.env` directly and imports nothing, so middleware can use it.
 * The values are validated at boot by `parseServerEnvironment`.
 */

type Environment = Readonly<Record<string, string | undefined>>;

export const CLOUD_REGION_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

export function cloudRegion(environment: Environment = process.env): string | null {
  return environment.HYPEQUERY_CLOUD_REGION?.trim() || null;
}

/** Whether this is our hosted deployment. */
export function isHostedCloud(environment: Environment = process.env): boolean {
  return cloudRegion(environment) !== null;
}

/**
 * How we run our own service. These belong to the deployment, not to a plan:
 * no licence turns them on, and they are the same for every organisation.
 */
export const HOSTED_ENTITLEMENTS = ["cloud-billing", "cloud-agent-feedback-digest"] as const;
export type HostedEntitlement = (typeof HOSTED_ENTITLEMENTS)[number];

/**
 * Whether this deployment runs one of our own service's features. Anything a
 * customer can buy depends on their organisation, so it is not accepted here:
 * ask `organizationHasEntitlement` (`lib/billing/organization-entitlements.ts`).
 */
export function instanceHasEntitlement(
  entitlement: HostedEntitlement,
  environment: Environment = process.env,
): boolean {
  return HOSTED_ENTITLEMENTS.includes(entitlement) && isHostedCloud(environment);
}
