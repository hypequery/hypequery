import { isHostedCloud } from "./instance";
import { licenseInForce, licenseStatus } from "./license";
import type { SelfHostedPlan } from "./plans";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * A self-hosted instance's plan: its licence's while that is in force (its
 * grace period included), and `oss` otherwise. Null in our hosted deployment, where plans are per
 * organisation (`lib/billing/organization-plan.ts`).
 *
 * Apart from `instance.ts` because checking a licence needs Node's crypto,
 * which middleware doesn't have.
 */
export function instancePlan(
  environment: Environment = process.env,
  now: Date = new Date(),
): SelfHostedPlan | null {
  if (isHostedCloud(environment)) return null;
  const license = licenseStatus(environment, now);
  return "license" in license && licenseInForce(license) ? license.license.plan : "oss";
}
