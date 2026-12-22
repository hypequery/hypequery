/**
 * What each plan includes (decision 0034 §3–§4). A feature asks for an
 * entitlement; it never asks which plan it is on or whether it is hosted.
 *
 * On the server, ask `organizationHasEntitlement`
 * (`lib/billing/organization-entitlements.ts`), or name the entitlement on the
 * operation (`lib/operations/define.ts`) and the runner asks for you.
 *
 * An entitlement is added here with the feature that reads it, not before.
 * Commercial allowances (executions, seats, AI credit) are not here: they are
 * the hosted plans' limits in `lib/billing/plan-catalog.ts`, and a self-hosted
 * instance has none.
 *
 * Pure, with no server imports: the browser may read it.
 */

import type { Plan } from "./plans";

export const ENTITLEMENTS = ["audit-log-viewer", "audit-log-export"] as const;
export type Entitlement = (typeof ENTITLEMENTS)[number];

const AUDIT_LOG: readonly Entitlement[] = ["audit-log-viewer", "audit-log-export"];

export const PLAN_ENTITLEMENTS: Readonly<Record<Plan, readonly Entitlement[]>> = Object.freeze({
  "cloud:beta": AUDIT_LOG,
  "cloud:starter": AUDIT_LOG,
  "cloud:pro": AUDIT_LOG,
  oss: [],
  "self-hosted:enterprise": AUDIT_LOG,
});

export function hasEntitlement(plan: Plan, entitlement: Entitlement): boolean {
  return PLAN_ENTITLEMENTS[plan].includes(entitlement);
}
