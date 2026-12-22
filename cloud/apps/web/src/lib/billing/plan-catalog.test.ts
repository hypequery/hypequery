import { describe, expect, it } from "vitest";

import { organizationPlan } from "@/db/schema";
import { CLOUD_ORGANIZATION_PLANS } from "@/lib/entitlements/plans";
import {
  DEFAULT_ORGANIZATION_PLAN,
  ORGANIZATION_PLANS,
  PLAN_CATALOG,
  isOrganizationPlan,
  planAllowances,
} from "./plan-catalog";

describe("plan catalog", () => {
  it("defines exactly the plans the database enum accepts", () => {
    expect([...organizationPlan.enumValues]).toEqual([...ORGANIZATION_PLANS]);
    expect(Object.keys(PLAN_CATALOG).sort()).toEqual([...ORGANIZATION_PLANS].sort());
  });

  it("makes beta the trial: $5 and 100k executions in total, 1 project, 5 seats (2026-11-20)", () => {
    expect(DEFAULT_ORGANIZATION_PLAN).toBe("beta");
    expect(PLAN_CATALOG.beta).toEqual({
      label: "Trial",
      period: "trial",
      executions: 100_000,
      monthlyExecutionCap: null,
      projects: 1,
      assistant: { creditCents: 500 },
      seats: 5,
      gateway: {},
    });
  });

  it("sells Starter as Build and Pro as Scale with the 2026-11-14 monthly allowances", () => {
    expect(PLAN_CATALOG.starter).toEqual({
      label: "Build",
      period: "month",
      executions: 1_000_000,
      monthlyExecutionCap: 10_000_000,
      projects: 1,
      assistant: { creditCents: 2_500 },
      seats: 50,
      gateway: {},
    });
    expect(PLAN_CATALOG.pro).toEqual({
      label: "Scale",
      period: "month",
      executions: 10_000_000,
      monthlyExecutionCap: 100_000_000,
      projects: null,
      assistant: { creditCents: 5_000 },
      seats: null,
      gateway: {},
    });
  });

  it("caps a paid plan's soft monthly executions at 10x its allowance; the trial has no cap", () => {
    for (const plan of CLOUD_ORGANIZATION_PLANS) {
      const { period, executions, monthlyExecutionCap } = PLAN_CATALOG[plan];
      expect(monthlyExecutionCap).toBe(period === "month" ? executions! * 10 : null);
    }
  });

  it("leaves no hosted plan without a spend limit, and has no daily assistant ceiling", () => {
    for (const plan of CLOUD_ORGANIZATION_PLANS) {
      const allowances = PLAN_CATALOG[plan];
      expect(allowances.executions).toBeGreaterThan(0);
      expect(allowances.assistant.creditCents).toBeGreaterThan(0);
      expect(Object.keys(allowances.assistant)).toEqual(["creditCents"]);
    }
    const { starter, pro } = PLAN_CATALOG;
    expect(pro.executions!).toBeGreaterThanOrEqual(starter.executions!);
    expect(pro.assistant.creditCents!).toBeGreaterThanOrEqual(starter.assistant.creditCents!);
  });

  it("gives a self-hosted instance no commercial allowance at all (decision 0034)", () => {
    expect(PLAN_CATALOG.self_hosted).toEqual({
      label: "Self-hosted",
      period: "month",
      executions: null,
      monthlyExecutionCap: null,
      projects: null,
      assistant: { creditCents: null },
      seats: null,
      gateway: {},
    });
  });

  it("has no free plan", () => {
    expect(isOrganizationPlan("free")).toBe(false);
  });

  it("reads a missing or unknown plan as the default", () => {
    expect(planAllowances(undefined)).toBe(PLAN_CATALOG.beta);
    expect(planAllowances("enterprise")).toBe(PLAN_CATALOG.beta);
    expect(planAllowances("pro")).toBe(PLAN_CATALOG.pro);
  });
});
