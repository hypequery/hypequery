/**
 * What each plan includes (decision 0034 §3–§4). A feature asks
 * `hasEntitlement(plan, …)`; it never asks whether the instance is hosted.
 *
 * Commercial allowances (executions, seats, AI credit) are not here: they are
 * the hosted plans' limits in `lib/billing/plan-catalog.ts`, and a self-hosted
 * instance has none.
 *
 * Pure, with no server imports: the browser may read it.
 */

import type { Plan } from "./plans";

export const ENTITLEMENTS = [
  // Hosted only: how we run our own service.
  "cloud-billing",
  "cloud-beta-gate",
  "cloud-signup-alerts",
  "cloud-eval-organizations",
  "cloud-agent-feedback-digest",
  // Paid when self-hosted; every hosted plan has them.
  "audit-log-viewer",
  "audit-log-export",
  // Planned (ROADMAP.md): named here so a plan can list them, but no feature
  // reads these six yet.
  "retention-controls",
  "white-label",
  "organization-creators",
  "admin-api",
  "scim",
  "project-roles",
  // Instance telemetry may be turned off (0034 §11).
  "telemetry-opt-out",
] as const;

export type Entitlement = (typeof ENTITLEMENTS)[number];

const CLOUD: readonly Entitlement[] = [
  "cloud-billing",
  "cloud-beta-gate",
  "cloud-signup-alerts",
  "cloud-eval-organizations",
  "cloud-agent-feedback-digest",
  "audit-log-viewer",
  "audit-log-export",
];

const SELF_HOSTED_PRO: readonly Entitlement[] = [
  "audit-log-viewer",
  "audit-log-export",
  "white-label",
];

const SELF_HOSTED_ENTERPRISE: readonly Entitlement[] = [
  ...SELF_HOSTED_PRO,
  "retention-controls",
  "organization-creators",
  "admin-api",
  "scim",
  "project-roles",
];

export const PLAN_ENTITLEMENTS: Readonly<Record<Plan, readonly Entitlement[]>> = Object.freeze({
  "cloud:beta": CLOUD,
  "cloud:starter": CLOUD,
  "cloud:pro": CLOUD,
  oss: ["telemetry-opt-out"],
  "self-hosted:pro": SELF_HOSTED_PRO,
  "self-hosted:enterprise": SELF_HOSTED_ENTERPRISE,
});

export function hasEntitlement(plan: Plan, entitlement: Entitlement): boolean {
  return PLAN_ENTITLEMENTS[plan].includes(entitlement);
}
