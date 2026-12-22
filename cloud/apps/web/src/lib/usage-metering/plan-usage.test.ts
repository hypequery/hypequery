import { describe, expect, it, vi } from "vitest";

import { PLAN_CATALOG } from "@/lib/billing/plan-catalog";
import {
  observePlanUsage,
  planUsageHeaders,
  planUsageMeta,
  planUsageOf,
  planUsageThresholds,
  type MonthlyExecutionCount,
} from "./plan-usage";

const count = (overrides: Partial<MonthlyExecutionCount> = {}): MonthlyExecutionCount => ({
  organizationId: "org-1",
  month: "2026-11-01",
  plan: "starter",
  executions: 10,
  overageExecutions: 0,
  ...overrides,
});

describe("plan hard caps in the catalog", () => {
  it("caps each paid plan at ten times its allowance; the trial has no soft limit", () => {
    expect(PLAN_CATALOG.beta.monthlyExecutionCap).toBeNull();
    for (const plan of [PLAN_CATALOG.starter, PLAN_CATALOG.pro]) {
      expect(plan.monthlyExecutionCap).toBe(plan.executions! * 10);
    }
  });
});

describe("planUsageOf", () => {
  it("reports nothing for the trial, or when the plan couldn't be read", () => {
    expect(planUsageOf(count({ plan: "beta", executions: 50_000_000 }))).toBeNull();
    expect(planUsageOf(count({ plan: null, executions: 50_000_000 }))).toBeNull();
  });

  it("warns only once the month passes the allowance", () => {
    expect(planUsageOf(count({ executions: 1_000_000 }))?.warning).toBeNull();
    expect(planUsageOf(count({ executions: 1_000_001, overageExecutions: 1 }))).toEqual({
      plan: "starter",
      month: "2026-11-01",
      executions: 1_000_001,
      includedExecutions: 1_000_000,
      overageExecutions: 1,
      executionCap: 10_000_000,
      warning: "overage",
    });
  });
});

describe("planUsageThresholds", () => {
  const at = (executions: number) => planUsageThresholds(planUsageOf(count({ executions }))!);

  it("fires each threshold for exactly one execution", () => {
    expect(at(799_999)).toEqual([]);
    expect(at(800_000)).toEqual(["allowance-approaching"]);
    expect(at(800_001)).toEqual([]);
    expect(at(1_000_000)).toEqual([]);
    expect(at(1_000_001)).toEqual(["allowance-exceeded"]);
    expect(at(1_000_002)).toEqual([]);
    expect(at(10_000_000)).toEqual(["cap-reached"]);
  });
});

describe("usage surfaces", () => {
  it("states the usage in REST headers, and the warning only past the allowance", () => {
    const within = planUsageOf(count({ executions: 42 }))!;
    expect(planUsageHeaders(within)).toEqual({
      "X-Hypequery-Plan-Executions": "42",
      "X-Hypequery-Plan-Executions-Included": "1000000",
      "X-Hypequery-Plan-Executions-Overage": "0",
      "X-Hypequery-Plan-Executions-Cap": "10000000",
    });
    const over = planUsageOf(count({ executions: 1_000_007, overageExecutions: 7 }))!;
    expect(planUsageHeaders(over)).toMatchObject({
      "X-Hypequery-Plan-Executions-Overage": "7",
      "X-Hypequery-Usage-Warning": "overage",
    });
    expect(planUsageMeta(over)).toEqual({
      "com.hypequery/usage": {
        plan: "starter",
        month: "2026-11-01",
        executions: 1_000_007,
        includedExecutions: 1_000_000,
        overageExecutions: 7,
        executionCap: 10_000_000,
        warning: "overage",
      },
    });
  });
});

describe("observePlanUsage", () => {
  it("notifies once per threshold and never fails the execution on a notice", () => {
    const notify = vi.fn();
    expect(observePlanUsage(count({ executions: 1_000_000 }), notify)?.warning).toBeNull();
    expect(notify).not.toHaveBeenCalled();
    observePlanUsage(count({ executions: 1_000_001, overageExecutions: 1 }), notify);
    expect(notify).toHaveBeenCalledWith({
      event: "plan_usage_threshold",
      organizationId: "org-1",
      plan: "starter",
      month: "2026-11-01",
      threshold: "allowance-exceeded",
      executions: 1_000_001,
      includedExecutions: 1_000_000,
      executionCap: 10_000_000,
    });
    notify.mockImplementation(() => {
      throw new Error("mailer down");
    });
    expect(observePlanUsage(count({ executions: 10_000_000 }), notify)?.warning).toBe("overage");
  });

  it("reports nothing for a duplicate delivery or the trial", () => {
    const notify = vi.fn();
    expect(observePlanUsage(undefined, notify)).toBeNull();
    expect(observePlanUsage(count({ plan: "beta", executions: 80_000 }), notify)).toBeNull();
    expect(notify).not.toHaveBeenCalled();
  });
});
