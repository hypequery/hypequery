import { describe, expect, it } from "vitest";

import { PLAN_CATALOG } from "./plan-catalog";
import {
  END_USER_PLAN_LIMIT_MESSAGE,
  PLAN_LIMIT_CODES,
  PLAN_LIMIT_STATUS,
  PlanLimitError,
  allowanceWindow,
  planLimitBody,
  planLimitDocsUrl,
  TRIAL_EXTENSION_URL,
  isPlanLimitMessage,
  planLimitRefusal,
  trialHasEnded,
  trialLimitInMessage,
} from "./plan-limits";

const now = new Date("2026-11-20T15:00:00Z");

describe("plan limit refusals", () => {
  it("uses one 402 and a stable code per limit, each with a docs page", () => {
    expect(PLAN_LIMIT_STATUS).toBe(402);
    expect(PLAN_LIMIT_CODES).toEqual({
      aiCredit: "HQ_CLOUD_PLAN_AI_CREDIT_EXHAUSTED",
      executions: "HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED",
      executionCap: "HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED",
      projects: "HQ_CLOUD_PLAN_PROJECT_LIMIT",
      seats: "HQ_CLOUD_PLAN_SEAT_LIMIT",
      trialEnded: "HQ_CLOUD_PLAN_TRIAL_ENDED",
    });
    expect(planLimitDocsUrl("HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED")).toBe(
      "https://hypequery.com/docs/errors/plan-executions-exhausted",
    );
  });

  it("counts a trial's totals over all time, and a paid plan's over the UTC month", () => {
    expect(allowanceWindow("trial", now)).toEqual({ from: null, until: null });
    expect(allowanceWindow("month", now)).toEqual({
      from: new Date("2026-11-01T00:00:00Z"),
      until: new Date("2026-12-01T00:00:00Z"),
    });
    // December rolls into January.
    expect(allowanceWindow("month", new Date("2026-12-31T23:59:59Z")).until).toEqual(
      new Date("2027-01-01T00:00:00Z"),
    );
  });

  it("tells a trial what it used, to upgrade or book a call to extend it; totals never reset", () => {
    const credit = planLimitRefusal("aiCredit", "beta", PLAN_CATALOG.beta, now);
    expect(credit).toEqual({
      limit: "aiCredit",
      code: "HQ_CLOUD_PLAN_AI_CREDIT_EXHAUSTED",
      message:
        "Your free trial's $5 of AI credit is used up. An organisation Admin can upgrade to Build or Scale, or book a call to extend the trial: https://cal.com/luke-reilly-jdi9su/hypequery-chat",
      plan: "beta",
      period: "trial",
      resetsAt: null,
    });
    expect(planLimitRefusal("executions", "beta", PLAN_CATALOG.beta, now).message).toBe(
      "Your free trial's 100,000 query executions are used up. An organisation Admin can upgrade to Build or Scale, or book a call to extend the trial: https://cal.com/luke-reilly-jdi9su/hypequery-chat",
    );
  });

  it("tells a paid plan when its month renews", () => {
    const executions = planLimitRefusal("executions", "starter", PLAN_CATALOG.starter, now);
    expect(executions.message).toBe(
      "Your organisation has used this month's 1,000,000 executions on the Build plan. It renews on 2026-12-01 (UTC). An organisation Admin can upgrade to Scale for more.",
    );
    expect(executions.resetsAt).toEqual(new Date("2026-12-01T00:00:00Z"));
    expect(planLimitRefusal("aiCredit", "pro", PLAN_CATALOG.pro, now).message).toBe(
      "Your organisation has used this month's $50 of AI credit on the Scale plan. It renews on 2026-12-01 (UTC). Contact hypequery about an Enterprise plan for more.",
    );
  });

  it("tells a paid plan at its hard cap when its month renews", () => {
    const cap = planLimitRefusal("executionCap", "starter", PLAN_CATALOG.starter, now);
    expect(cap).toMatchObject({
      code: "HQ_CLOUD_PLAN_EXECUTION_CAP_REACHED",
      message:
        "Your organisation has reached the 10,000,000 executions a month the Build plan allows, overage included. It renews on 2026-12-01 (UTC). An organisation Admin can upgrade to Scale for more.",
      resetsAt: new Date("2026-12-01T00:00:00Z"),
    });
    expect(planLimitRefusal("executionCap", "pro", PLAN_CATALOG.pro, now).message).toMatch(
      /^Your organisation has reached the 100,000,000 executions a month the Scale plan allows/,
    );
  });

  it("words project and seat limits, which never renew", () => {
    const projects = planLimitRefusal("projects", "starter", PLAN_CATALOG.starter, now);
    expect(projects.message).toBe(
      "The Build plan includes 1 project. An organisation Admin can upgrade to Scale for more.",
    );
    expect(projects.resetsAt).toBeNull();
    expect(planLimitRefusal("seats", "beta", PLAN_CATALOG.beta, now).message).toMatch(
      /^The Trial plan includes 5 seats, pending invitations included\./,
    );
  });

  it("carries a refusal to the caller as an error and as the app's JSON body", () => {
    const refusal = planLimitRefusal("projects", "beta", PLAN_CATALOG.beta, now);
    const error = new PlanLimitError(refusal);
    expect(error.message).toBe(refusal.message);
    expect(error.refusal).toBe(refusal);
    expect(planLimitBody(refusal)).toEqual({
      error: refusal.message,
      code: "HQ_CLOUD_PLAN_PROJECT_LIMIT",
      docsUrl: "https://hypequery.com/docs/errors/plan-project-limit",
      extendTrialUrl: TRIAL_EXTENSION_URL,
    });
    // A paid plan's refusal has no trial to extend.
    expect(
      planLimitBody(planLimitRefusal("projects", "starter", PLAN_CATALOG.starter, now)),
    ).not.toHaveProperty("extendTrialUrl");
  });

  it("names the call that extends a trial", () => {
    expect(TRIAL_EXTENSION_URL).toBe("https://cal.com/luke-reilly-jdi9su/hypequery-chat");
  });

  it("recognises a trial's refusals by their message, for screens without the code", () => {
    const credit = planLimitRefusal("aiCredit", "beta", PLAN_CATALOG.beta, now).message;
    const executions = planLimitRefusal("executions", "beta", PLAN_CATALOG.beta, now).message;
    expect(trialLimitInMessage(credit)).toBe("aiCredit");
    expect(trialLimitInMessage(executions)).toBe("executions");
    // A paid plan, another trial limit, or anything else isn't a trial allowance running out.
    expect(
      trialLimitInMessage(
        planLimitRefusal("aiCredit", "starter", PLAN_CATALOG.starter, now).message,
      ),
    ).toBeNull();
    expect(
      trialLimitInMessage(planLimitRefusal("seats", "beta", PLAN_CATALOG.beta, now).message),
    ).toBeNull();
    expect(trialLimitInMessage("The query could not run.")).toBeNull();
    expect(trialLimitInMessage(null)).toBeNull();
  });

  it("says a trial whose days are over has ended, with both ways forward", () => {
    const refusal = planLimitRefusal("trialEnded", "beta", PLAN_CATALOG.beta, now);
    expect(refusal).toMatchObject({
      code: "HQ_CLOUD_PLAN_TRIAL_ENDED",
      period: "trial",
      resetsAt: null,
    });
    expect(refusal.message).toMatch(/^Your free trial has ended\. /);
    expect(refusal.message).toContain("upgrade to Build or Scale");
    expect(refusal.message).toContain(TRIAL_EXTENSION_URL);
    expect(trialLimitInMessage(refusal.message)).toBe("trialEnded");
    expect(isPlanLimitMessage(refusal.message)).toBe(true);
    expect(planLimitBody(refusal)).toMatchObject({ extendTrialUrl: TRIAL_EXTENSION_URL });
  });

  it("ends a trial at its stored moment, and never one without an end date", () => {
    const ends = new Date("2026-12-13T12:00:00Z");
    expect(trialHasEnded(ends, new Date("2026-12-13T11:59:59Z"))).toBe(false);
    expect(trialHasEnded(ends, ends)).toBe(true);
    expect(trialHasEnded(null, new Date("2030-01-01T00:00:00Z"))).toBe(false);
  });

  it("recognises every plan refusal's message, and nothing else", () => {
    for (const plan of ["beta", "starter", "pro"] as const)
      for (const limit of ["aiCredit", "executions", "executionCap", "projects", "seats"] as const)
        expect(
          isPlanLimitMessage(planLimitRefusal(limit, plan, PLAN_CATALOG[plan], now).message),
        ).toBe(true);
    expect(isPlanLimitMessage("The assistant could not respond. Try again.")).toBe(false);
    expect(isPlanLimitMessage(undefined)).toBe(false);
    expect(END_USER_PLAN_LIMIT_MESSAGE).not.toMatch(/trial|plan|upgrade/i);
  });
});
