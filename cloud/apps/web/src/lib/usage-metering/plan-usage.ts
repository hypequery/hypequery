/**
 * Soft plan limits (decision 0014 §7): what a paid organisation is told
 * about its month's executions. Pure, with no server imports.
 *
 * Admission is `lib/limits/execution-allowance.ts` (with
 * `overage: "serve"`): past a paid plan's monthly `executions` the gateway
 * keeps serving, and only its `monthlyExecutionCap` refuses
 * (`HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED`, 402). The trial (`beta`) is a hard
 * stop at its allowance and is never warned here.
 *
 * The ledger write (`insertBillableUsage`) counts each new execution on
 * `organization_execution_month` in the same statement, as overage when it
 * passes the allowance it was admitted under, and returns the month. That
 * return is all this module needs, so the usage headers, MCP `_meta` and
 * threshold notices cost no extra query.
 */

import { planAllowances, type OrganizationPlan } from "@/lib/billing/plan-catalog";

/** An organisation's month after one billable execution, as the ledger write returns it. */
export interface MonthlyExecutionCount {
  readonly organizationId: string;
  /** The UTC month's first day, `YYYY-MM-01`. */
  readonly month: string;
  /** The plan the execution was counted under; null when it couldn't be read. */
  readonly plan: OrganizationPlan | null;
  /** Billable executions this month, this one included. */
  readonly executions: number;
  /** Of those, executions served past the plan's allowance. */
  readonly overageExecutions: number;
}

/** The plan an execution was admitted under and the allowance its overage counts against. */
export interface BillablePlan {
  readonly plan: OrganizationPlan;
  /** The paid plan's monthly `executions`; null for the trial, which has no overage. */
  readonly includedExecutions: number | null;
}

/** A metered plan's usage after an execution, as REST headers and MCP `_meta` carry it. */
export interface PlanUsage {
  readonly plan: OrganizationPlan;
  readonly month: string;
  readonly executions: number;
  readonly includedExecutions: number;
  readonly overageExecutions: number;
  /** Null when the plan has no cap. */
  readonly executionCap: number | null;
  /** `overage` once the month's executions pass the allowance. */
  readonly warning: "overage" | null;
}

/** A threshold one execution crossed; each is crossed by exactly one execution a month. */
export type PlanUsageThreshold = "allowance-approaching" | "allowance-exceeded" | "cap-reached";

export interface PlanUsageNotice {
  readonly event: "plan_usage_threshold";
  readonly organizationId: string;
  readonly plan: OrganizationPlan;
  readonly month: string;
  readonly threshold: PlanUsageThreshold;
  readonly executions: number;
  readonly includedExecutions: number;
  readonly executionCap: number | null;
}

/** The share of the allowance at which an organisation is told it is close. */
export const PLAN_USAGE_APPROACHING_SHARE = 0.8;

/** A paid plan's usage after this count; null for the trial or an unknown plan. */
export function planUsageOf(count: MonthlyExecutionCount): PlanUsage | null {
  if (count.plan === null) return null;
  const allowances = planAllowances(count.plan);
  const included = allowances.executions;
  if (allowances.period !== "month" || included === null) return null;
  return {
    plan: count.plan,
    month: count.month,
    executions: count.executions,
    includedExecutions: included,
    overageExecutions: count.overageExecutions,
    executionCap: allowances.monthlyExecutionCap,
    warning: count.executions > included ? "overage" : null,
  };
}

/**
 * The thresholds this execution crossed. The month's counter is incremented
 * atomically and returns each value once, so each threshold fires for exactly
 * one execution a month (unless the plan changes mid-month and skips it).
 */
export function planUsageThresholds(usage: PlanUsage): readonly PlanUsageThreshold[] {
  const crossed: PlanUsageThreshold[] = [];
  const approaching = Math.ceil(usage.includedExecutions * PLAN_USAGE_APPROACHING_SHARE);
  if (approaching > 0 && usage.executions === approaching) crossed.push("allowance-approaching");
  if (usage.executions === usage.includedExecutions + 1) crossed.push("allowance-exceeded");
  if (usage.executionCap !== null && usage.executions === usage.executionCap) {
    crossed.push("cap-reached");
  }
  return crossed;
}

/**
 * The notice hook: called once per threshold per organisation per month.
 *
 * TODO: email the organisation's Admins and show an in-app
 * banner (Settings › Billing) from this event. Until then it is a
 * structured log line operators can alert on.
 */
export function notifyPlanUsage(notice: PlanUsageNotice): void {
  console.warn("Organisation plan usage threshold crossed.", notice);
}

/**
 * REST response headers for a metered plan's usage. Set only for the
 * organisation's own callers (members and API keys), never for an embedded
 * end user, to whom the organisation's usage is not theirs to see.
 */
export function planUsageHeaders(usage: PlanUsage): Record<string, string> {
  return {
    "X-Hypequery-Plan-Executions": String(usage.executions),
    "X-Hypequery-Plan-Executions-Included": String(usage.includedExecutions),
    "X-Hypequery-Plan-Executions-Overage": String(usage.overageExecutions),
    ...(usage.executionCap === null
      ? {}
      : { "X-Hypequery-Plan-Executions-Cap": String(usage.executionCap) }),
    ...(usage.warning === null ? {} : { "X-Hypequery-Usage-Warning": usage.warning }),
  };
}

/** The same usage in an MCP result's `_meta`, namespaced as the MCP spec requires. */
export function planUsageMeta(usage: PlanUsage) {
  return {
    "com.hypequery/usage": {
      plan: usage.plan,
      month: usage.month,
      executions: usage.executions,
      includedExecutions: usage.includedExecutions,
      overageExecutions: usage.overageExecutions,
      executionCap: usage.executionCap,
      warning: usage.warning,
    },
  } as const;
}

/**
 * A ledger write's month as the caller's usage, firing the notices of any
 * threshold it crossed. Null for a duplicate delivery (the first delivery
 * already reported it), the trial, or an unknown plan.
 */
export function observePlanUsage(
  count: MonthlyExecutionCount | undefined,
  notify: (notice: PlanUsageNotice) => void = notifyPlanUsage,
): PlanUsage | null {
  if (!count) return null;
  const usage = planUsageOf(count);
  if (!usage) return null;
  for (const threshold of planUsageThresholds(usage)) {
    try {
      notify({
        event: "plan_usage_threshold",
        organizationId: count.organizationId,
        plan: usage.plan,
        month: count.month,
        threshold,
        executions: usage.executions,
        includedExecutions: usage.includedExecutions,
        executionCap: usage.executionCap,
      });
    } catch {
      // A notice must never fail the execution it describes.
    }
  }
  return usage;
}
