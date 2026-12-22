/**
 * The commercial plan catalog (decision 0014 §7): what each plan
 * includes. It has no server imports, so the browser can read it for Settings ›
 * Billing.
 *
 * Allowances are commercial and separate from decision 0010's safety limits.
 * The per-caller, per-project and per-tenant gateway limits, and every
 * executor ceiling, stay deployment defaults whatever the plan. A plan may only set the
 * organisation and per-user gateway scopes, and only with load-test evidence
 * (0010 "Revisit"), so none does yet.
 *
 * Plan enforcement applies every allowance here (`plan-limits.ts`, `plan-enforcement.ts`,
 * `lib/limits/execution-allowance.ts`). There is no daily assistant ceiling on
 * any plan: AI credit is the only assistant limit (0014 §7, amended 2026-11-20).
 *
 * A paid plan's executions are a soft limit: past `executions` the
 * gateway keeps serving, meters overage and warns, and refuses only at
 * `monthlyExecutionCap`. The trial's are a hard stop.
 */

import { CLOUD_ORGANIZATION_PLANS, type CloudOrganizationPlan } from "@/lib/entitlements/plans";

export const ORGANIZATION_PLANS = [...CLOUD_ORGANIZATION_PLANS, "self_hosted"] as const;

/**
 * `beta` is the trial plan every organisation is on until it subscribes (and
 * returns to when a subscription ends); the 10-day trial uses its limits.
 *
 * `self_hosted` is what every organisation on a self-hosted instance is on
 * (decision 0034): no commercial allowance of any kind. It is never sold and
 * never honoured in our hosted deployment (`effectivePlan`).
 */
export type OrganizationPlan = (typeof ORGANIZATION_PLANS)[number];

/**
 * How long a new organisation's trial runs (decision 0014 §7, amended
 * 2026-12-03). Its end is stored on `organization_subscription.trial_ends_at`
 * when the organisation is created; an organisation without one (every
 * organisation from before trials had one) has no end date.
 */
export const TRIAL_DAYS = 10;

/** The plan an organisation without an assignment is on. */
export const DEFAULT_ORGANIZATION_PLAN: CloudOrganizationPlan = "beta";

/**
 * How executions and AI credit are counted against the plan:
 * - `trial`: totals for the life of the organisation, never reset. Every
 *   execution and every dollar of AI credit the organisation has ever used
 *   counts, whenever it was used (see `docs/usage-metering.md` § Plan allowances).
 * - `month`: per UTC calendar month.
 */
export type AllowancePeriod = "trial" | "month";

export type PlanAllowances = {
  readonly label: string;
  readonly period: AllowancePeriod;
  /**
   * Billable dataset executions (rows in the usage ledger) included per
   * `period`. `null` is not metered against an allowance.
   */
  readonly executions: number | null;
  /**
   * Billable executions per UTC calendar month past which the gateway refuses.
   *Between `executions` and this, a paid plan's executions are served
   * and metered as overage. `null` for the trial, whose `executions` is a hard
   * stop, and for a plan never refused for volume.
   */
  readonly monthlyExecutionCap: number | null;
  /** Projects the organisation may have. `null` is unlimited. */
  readonly projects: number | null;
  readonly assistant: {
    /**
     * AI credit included per `period`, in US cents of model-provider cost,
     * the app's chat and embedded chat together. `null` is not metered against an
     * allowance.
     */
    readonly creditCents: number | null;
  };
  /**
   * Organisation members, pending invitations included. Embedded-chat end
   * users are never seats. `null` is unlimited.
   */
  readonly seats: number | null;
  /** Gateway scopes the plan sets over the deployment defaults (see above). */
  readonly gateway: {
    readonly organization?: {
      readonly requestsPerMinute?: number;
      readonly burst?: number;
      readonly maxConcurrent?: number;
    };
    readonly user?: {
      readonly requestsPerMinute?: number;
      readonly burst?: number;
      readonly dailyExecutions?: number;
    };
  };
};

/**
 * Starter is sold as Build and Pro as Scale (0014 §7, amended 2026-11-14).
 * Beta is the trial (amended 2026-11-20): $5 of AI credit and 100,000
 * executions in total, one project and five seats, all hard stops.
 */
export const PLAN_CATALOG: { readonly [Plan in OrganizationPlan]: PlanAllowances } = Object.freeze({
  beta: Object.freeze({
    label: "Trial",
    period: "trial",
    executions: 100_000,
    monthlyExecutionCap: null,
    projects: 1,
    assistant: Object.freeze({ creditCents: 500 }),
    seats: 5,
    gateway: Object.freeze({}),
  }),
  starter: Object.freeze({
    label: "Build",
    period: "month",
    executions: 1_000_000,
    monthlyExecutionCap: 10_000_000,
    projects: 1,
    assistant: Object.freeze({ creditCents: 2_500 }),
    seats: 50,
    gateway: Object.freeze({}),
  }),
  pro: Object.freeze({
    label: "Scale",
    period: "month",
    executions: 10_000_000,
    monthlyExecutionCap: 100_000_000,
    projects: null,
    assistant: Object.freeze({ creditCents: 5_000 }),
    seats: null,
    gateway: Object.freeze({}),
  }),
  self_hosted: Object.freeze({
    label: "Self-hosted",
    period: "month",
    executions: null,
    monthlyExecutionCap: null,
    projects: null,
    assistant: Object.freeze({ creditCents: null }),
    seats: null,
    gateway: Object.freeze({}),
  }),
});

export function isOrganizationPlan(value: unknown): value is OrganizationPlan {
  return (ORGANIZATION_PLANS as readonly unknown[]).includes(value);
}

/** A missing or unrecognised plan reads as the default plan. */
export function planAllowances(plan: unknown): PlanAllowances {
  return PLAN_CATALOG[isOrganizationPlan(plan) ? plan : DEFAULT_ORGANIZATION_PLAN];
}
