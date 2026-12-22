import { describe, expect, it, vi } from "vitest";

import type { GatewayExecutionLimiter } from "./shared-limiter";
import { PLAN_CATALOG, type OrganizationPlan } from "@/lib/billing/plan-catalog";
import {
  NEAR_CACHE_MS,
  REFUSED_CACHE_MS,
  ROOMY_CACHE_MS,
  createExecutionAllowance,
  withExecutionAllowance,
} from "./execution-allowance";

const scope = { projectId: "project-1", identity: "credential:project-1:key" };

function setup(input: {
  plan?: OrganizationPlan;
  used?: number | (() => number);
  overage?: "block" | "serve";
  at?: string;
  trialEndsAt?: string;
}) {
  let clock = new Date(input.at ?? "2026-11-20T12:00:00Z").getTime();
  const plan = { current: input.plan ?? ("beta" as OrganizationPlan) };
  const used = { current: input.used ?? 0 };
  const executionsUsed = vi.fn(
    async (
      ...window: [organizationId: string, from: Date | null, until: Date | null, atMost: number]
    ) => {
      void window;
      return typeof used.current === "function" ? used.current() : used.current;
    },
  );
  const trialEndsAt = { current: input.trialEndsAt ? new Date(input.trialEndsAt) : null };
  const planOf = vi.fn(async () => ({
    plan: plan.current,
    allowances: PLAN_CATALOG[plan.current],
    trialEndsAt: plan.current === "beta" ? trialEndsAt.current : null,
  }));
  const organizationOf = vi.fn(async () => "org-1");
  const allowance = createExecutionAllowance({
    organizationOf,
    planOf,
    executionsUsed,
    now: () => new Date(clock),
    ...(input.overage ? { overage: input.overage } : {}),
    onReadFailed: () => undefined,
  });
  return {
    allowance,
    executionsUsed,
    planOf,
    organizationOf,
    plan,
    used,
    trialEndsAt,
    advance: (ms: number) => {
      clock += ms;
    },
    setClock: (iso: string) => {
      clock = new Date(iso).getTime();
    },
  };
}

describe("plan execution allowance", () => {
  it("admits a trial under 100,000 executions in total, and refuses at it", async () => {
    const { allowance, executionsUsed } = setup({ used: 99_999 });
    expect((await allowance.check(scope)).refusal).toBeNull();
    // A trial counts every execution the organisation ever ran: no window.
    // It need count no further than the allowance.
    expect(executionsUsed).toHaveBeenCalledWith("org-1", null, null, 100_000);

    const exhausted = setup({ used: 100_000 });
    const { refusal } = await exhausted.allowance.check(scope);
    expect(refusal).toMatchObject({
      code: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
      plan: "beta",
      period: "trial",
      resetsAt: null,
    });
  });

  it("counts a paid plan's month, which starts again on the 1st (UTC)", async () => {
    const { allowance, executionsUsed, used, setClock } = setup({
      plan: "starter",
      used: 1_000_000,
      at: "2026-11-30T23:59:00Z",
    });
    expect((await allowance.check(scope)).refusal).toMatchObject({
      code: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
      plan: "starter",
      period: "month",
      resetsAt: new Date("2026-12-01T00:00:00Z"),
    });
    expect(executionsUsed).toHaveBeenLastCalledWith(
      "org-1",
      new Date("2026-11-01T00:00:00Z"),
      new Date("2026-12-01T00:00:00Z"),
      1_000_000,
    );
    // A minute later it is December: the cached refusal ends with the month.
    used.current = 0;
    setClock("2026-12-01T00:00:00Z");
    expect((await allowance.check(scope)).refusal).toBeNull();
    expect(executionsUsed).toHaveBeenLastCalledWith(
      "org-1",
      new Date("2026-12-01T00:00:00Z"),
      new Date("2027-01-01T00:00:00Z"),
      1_000_000,
    );
  });

  it("doesn't hold a paid organisation to the trial's totals", async () => {
    // 5M executions over its life, 200k this month: fine on Build, refused on the trial.
    const { allowance, executionsUsed } = setup({ plan: "starter" });
    executionsUsed.mockImplementation(async (_org, from) => (from === null ? 5_000_000 : 200_000));
    expect((await allowance.check(scope)).refusal).toBeNull();
    const trial = setup({ plan: "beta" });
    trial.executionsUsed.mockImplementation(async (_org, from) =>
      from === null ? 5_000_000 : 200_000,
    );
    expect((await trial.allowance.check(scope)).refusal).toMatchObject({ plan: "beta" });
  });

  it("reads the ledger once per cache window, sooner near the allowance", async () => {
    const { allowance, executionsUsed, used, advance } = setup({ used: 10 });
    await allowance.check(scope);
    await allowance.check(scope);
    expect(executionsUsed).toHaveBeenCalledTimes(1);
    advance(ROOMY_CACHE_MS);
    used.current = 95_000;
    await allowance.check(scope);
    expect(executionsUsed).toHaveBeenCalledTimes(2);
    // Within 10% of the allowance the count is kept only briefly.
    advance(NEAR_CACHE_MS - 1);
    await allowance.check(scope);
    expect(executionsUsed).toHaveBeenCalledTimes(2);
    advance(1);
    await allowance.check(scope);
    expect(executionsUsed).toHaveBeenCalledTimes(3);
  });

  it("re-reads the ledger before its own admissions could pass the allowance", async () => {
    const { allowance, executionsUsed, used } = setup({ used: 99_998 });
    expect((await allowance.check(scope)).refusal).toBeNull();
    allowance.admitted("org-1");
    expect((await allowance.check(scope)).refusal).toBeNull();
    allowance.admitted("org-1");
    expect(executionsUsed).toHaveBeenCalledTimes(1);
    // Two admitted against two left: the next check reads the ledger again.
    used.current = 100_000;
    expect((await allowance.check(scope)).refusal).toMatchObject({
      code: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
    });
    expect(executionsUsed).toHaveBeenCalledTimes(2);
  });

  it("keeps a refusal for a while, then sees an upgrade", async () => {
    const { allowance, plan, advance } = setup({ used: 100_000 });
    expect((await allowance.check(scope)).refusal).not.toBeNull();
    plan.current = "starter";
    expect((await allowance.check(scope)).refusal).not.toBeNull();
    advance(REFUSED_CACHE_MS);
    expect((await allowance.check(scope)).refusal).toBeNull();
  });

  it("lets the gateway serve a paid plan's overage, never a trial's", async () => {
    const paid = setup({ plan: "pro", used: 20_000_000, overage: "serve" });
    expect((await paid.allowance.check(scope)).refusal).toBeNull();
    // A paid plan's month is counted only up to its cap.
    expect(paid.executionsUsed).toHaveBeenCalledWith(
      "org-1",
      new Date("2026-11-01T00:00:00Z"),
      new Date("2026-12-01T00:00:00Z"),
      100_000_000,
    );
    const trial = setup({ plan: "beta", used: 100_000, overage: "serve" });
    expect((await trial.allowance.check(scope)).refusal).toMatchObject({
      code: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
      plan: "beta",
      resetsAt: null,
    });
    expect(trial.executionsUsed).toHaveBeenCalledWith("org-1", null, null, 100_000);
  });

  it("serves Build past its allowance and refuses it at the 10M cap", async () => {
    const over = setup({ plan: "starter", used: 9_999_999, overage: "serve" });
    expect((await over.allowance.check(scope)).refusal).toBeNull();
    const capped = setup({ plan: "starter", used: 10_000_000, overage: "serve" });
    expect((await capped.allowance.check(scope)).refusal).toMatchObject({
      code: "HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED",
      plan: "starter",
      period: "month",
      resetsAt: new Date("2026-12-01T00:00:00Z"),
    });
  });

  it("serves Scale past its allowance and refuses it at the 100M cap", async () => {
    const over = setup({ plan: "pro", used: 99_999_999, overage: "serve" });
    expect((await over.allowance.check(scope)).refusal).toBeNull();
    const capped = setup({ plan: "pro", used: 100_000_000, overage: "serve" });
    expect((await capped.allowance.check(scope)).refusal).toMatchObject({
      code: "HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED",
      plan: "pro",
    });
  });

  it("re-reads the count before its own admissions could pass the cap", async () => {
    const { allowance, executionsUsed, used } = setup({
      plan: "starter",
      used: 9_999_999,
      overage: "serve",
    });
    expect((await allowance.check(scope)).refusal).toBeNull();
    allowance.admitted("org-1");
    used.current = 10_000_000;
    expect((await allowance.check(scope)).refusal).toMatchObject({
      code: "HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED",
    });
    expect(executionsUsed).toHaveBeenCalledTimes(2);
  });

  it("names the plan a project was admitted under for the ledger write, without a query", async () => {
    const paid = setup({ plan: "starter", overage: "serve" });
    expect(paid.allowance.billablePlan("project-1")).toBeUndefined();
    await paid.allowance.check(scope);
    expect(paid.allowance.billablePlan("project-1")).toEqual({
      plan: "starter",
      includedExecutions: 1_000_000,
    });
    expect(paid.planOf).toHaveBeenCalledTimes(1);
    // The trial has no overage, so no allowance to count it against.
    const trial = setup({ plan: "beta", overage: "serve" });
    await trial.allowance.check(scope);
    expect(trial.allowance.billablePlan("project-1")).toEqual({
      plan: "beta",
      includedExecutions: null,
    });
  });

  it("looks a project's organisation up once, and admits when the ledger is unreadable", async () => {
    const { allowance, organizationOf, executionsUsed } = setup({});
    await allowance.check(scope);
    await allowance.check(scope);
    expect(organizationOf).toHaveBeenCalledTimes(1);
    executionsUsed.mockRejectedValue(new Error("db down"));
    const failing = setup({});
    failing.executionsUsed.mockRejectedValue(new Error("db down"));
    expect((await failing.allowance.check(scope)).refusal).toBeNull();
  });
});

describe("plan execution allowance: the 10-day trial", () => {
  it("refuses a trial whose days are over, whatever it has used, without a count", async () => {
    const { allowance, executionsUsed } = setup({
      used: 0,
      at: "2026-12-13T12:00:00Z",
      trialEndsAt: "2026-12-13T12:00:00Z",
    });
    expect((await allowance.check(scope)).refusal).toMatchObject({
      code: "HQ_CLOUD_PLAN_TRIAL_ENDED",
      plan: "beta",
      resetsAt: null,
    });
    expect(executionsUsed).not.toHaveBeenCalled();
  });

  it("admits until the trial ends, never keeping a read past that moment", async () => {
    const { allowance, planOf, advance } = setup({
      used: 0,
      at: "2026-12-13T11:59:30Z",
      trialEndsAt: "2026-12-13T12:00:00Z",
    });
    expect((await allowance.check(scope)).refusal).toBeNull();
    // Well inside the 60s cache window, but past the trial's end.
    advance(31_000);
    expect((await allowance.check(scope)).refusal).toMatchObject({
      code: "HQ_CLOUD_PLAN_TRIAL_ENDED",
    });
    expect(planOf).toHaveBeenCalledTimes(2);
  });

  it("serves an organisation that upgraded after its trial ended", async () => {
    const { allowance, plan, advance } = setup({
      at: "2026-12-20T12:00:00Z",
      trialEndsAt: "2026-12-13T12:00:00Z",
    });
    expect((await allowance.check(scope)).refusal).not.toBeNull();
    plan.current = "starter";
    advance(REFUSED_CACHE_MS);
    expect((await allowance.check(scope)).refusal).toBeNull();
  });

  it("serves a trial without an end date (organisations from before trials had one)", async () => {
    const { allowance } = setup({ at: "2027-06-01T00:00:00Z" });
    expect((await allowance.check(scope)).refusal).toBeNull();
  });
});

describe("withExecutionAllowance", () => {
  function limiter(): GatewayExecutionLimiter & { acquire: ReturnType<typeof vi.fn> } {
    return { acquire: vi.fn(async () => ({ allowed: true as const, release: () => undefined })) };
  }

  it("refuses before the safety limits, so a refused execution takes no rate or quota", async () => {
    const { allowance } = setup({ used: 100_000 });
    const inner = limiter();
    const permit = await withExecutionAllowance(inner, allowance).acquire(scope);
    expect(permit).toMatchObject({
      allowed: false,
      retryAfterSeconds: 0,
      plan: { code: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED" },
    });
    expect(inner.acquire).not.toHaveBeenCalled();
  });

  it("passes the organisation on to the limiter and counts what it admits", async () => {
    const { allowance, used, executionsUsed } = setup({ used: 99_999 });
    const inner = limiter();
    const admitted = vi.fn(allowance.admitted);
    const wrapped = withExecutionAllowance(inner, {
      check: allowance.check,
      admitted,
      billablePlan: allowance.billablePlan,
    });
    expect((await wrapped.acquire(scope)).allowed).toBe(true);
    expect(inner.acquire).toHaveBeenCalledWith({ ...scope, organizationId: "org-1" });
    expect(admitted).toHaveBeenCalledWith("org-1");
    // The one left is spent: the next reads the ledger (now billed) and is refused.
    used.current = 100_000;
    expect(await wrapped.acquire(scope)).toMatchObject({ allowed: false });
    expect(executionsUsed).toHaveBeenCalledTimes(2);
  });
});
