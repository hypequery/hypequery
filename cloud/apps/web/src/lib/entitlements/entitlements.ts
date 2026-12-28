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

export const ENTITLEMENTS = [
  "audit-log-viewer",
  "audit-log-export",
  "custom-data-retention",
] as const;
export type Entitlement = (typeof ENTITLEMENTS)[number];

/** What Settings › Licence says about each. */
export const ENTITLEMENT_LABELS: Readonly<
  Record<Entitlement, { readonly name: string; readonly description: string }>
> = {
  "audit-log-viewer": {
    name: "Audit log",
    description:
      "Who published, changed members, keys or connections, and when. Events are recorded with or without a licence, and kept for 400 days unless you set another period.",
  },
  "audit-log-export": {
    name: "Audit log export",
    description: "Download the audit log as CSV or NDJSON.",
  },
  "custom-data-retention": {
    name: "Custom data retention",
    description: "Choose how long request logs, chats and the audit log are kept.",
  },
};

/** Every hosted plan and the self-hosted licence. */
const PAID: readonly Entitlement[] = [
  "audit-log-viewer",
  "audit-log-export",
  "custom-data-retention",
];

export const PLAN_ENTITLEMENTS: Readonly<Record<Plan, readonly Entitlement[]>> = Object.freeze({
  "cloud:beta": PAID,
  "cloud:starter": PAID,
  "cloud:pro": PAID,
  oss: [],
  "self-hosted:enterprise": PAID,
});

export function hasEntitlement(plan: Plan, entitlement: Entitlement): boolean {
  return PLAN_ENTITLEMENTS[plan].includes(entitlement);
}
