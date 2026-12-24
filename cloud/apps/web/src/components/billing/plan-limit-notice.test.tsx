// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryError } from "@hypequery/embed/internal/ui";

import { PLAN_CATALOG } from "@/lib/billing/plan-catalog";
import { TRIAL_EXTENSION_URL, planLimitRefusal } from "@/lib/billing/plan-limits";

import { PlanLimitNotice } from "./plan-limit-notice";
import { PlanLimitRefusals } from "./plan-limit-refusals";

const now = new Date("2026-12-03T12:00:00Z");
const trialCredit = planLimitRefusal("aiCredit", "beta", PLAN_CATALOG.beta, now).message;
const trialExecutions = planLimitRefusal("executions", "beta", PLAN_CATALOG.beta, now).message;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("plan limit notice", () => {
  it("says the trial's AI credit ran out and offers both ways on, without the raw message", () => {
    render(<PlanLimitNotice message={trialCredit} />);
    const notice = screen.getByRole("alert");
    expect(notice.textContent).toContain("Your free trial's AI credit is used up.");
    expect(notice.textContent).not.toContain("cal.com");
    expect(screen.getByRole("button", { name: "Upgrade to Build" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Upgrade to Scale" })).toBeTruthy();
    const call = screen.getByRole("link", { name: "Book a call to extend" });
    expect(call.getAttribute("href")).toBe(TRIAL_EXTENSION_URL);
    expect(call.getAttribute("target")).toBe("_blank");
    expect(call.getAttribute("rel")).toContain("noopener");
  });

  it("says the trial's query executions ran out", () => {
    render(<PlanLimitNotice message={trialExecutions} />);
    expect(screen.getByRole("alert").textContent).toContain(
      "Your free trial's query executions are used up.",
    );
  });

  it("says the trial has ended, with both ways on", () => {
    render(
      <PlanLimitNotice
        message={planLimitRefusal("trialEnded", "beta", PLAN_CATALOG.beta, now).message}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("Your free trial has ended.");
    expect(screen.getByRole("button", { name: "Upgrade to Build" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Book a call to extend" })).toBeTruthy();
  });

  it("shows a paid plan's refusal as it is, with no trial to extend", () => {
    const paid = planLimitRefusal("aiCredit", "starter", PLAN_CATALOG.starter, now).message;
    render(<PlanLimitNotice message={paid} />);
    expect(screen.getByRole("alert").textContent).toBe(paid);
    expect(screen.queryByRole("link", { name: "Book a call to extend" })).toBeNull();
  });

  it("starts Checkout for the plan chosen and goes there", async () => {
    const fetch = vi.fn(async () => Response.json({ url: "https://checkout.stripe.com/c/s1" }));
    const assign = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("location", { ...window.location, assign });
    render(<PlanLimitNotice message={trialCredit} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Upgrade to Scale" }));
    expect(fetch).toHaveBeenCalledWith(
      "/api/billing/checkout",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ plan: "pro", interval: "month" }),
      }),
    );
    expect(assign).toHaveBeenCalledWith("https://checkout.stripe.com/c/s1");
  });

  it("says why Checkout couldn't start, e.g. for someone who isn't an Admin", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { error: "Ask an organisation owner or admin to manage billing." },
          { status: 403 },
        ),
      ),
    );
    render(<PlanLimitNotice message={trialCredit} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Upgrade to Build" }));
    expect((await screen.findByRole("status")).textContent).toBe(
      "Ask an organisation owner or admin to manage billing.",
    );
    expect(
      (screen.getByRole("button", { name: "Upgrade to Build" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });
});

describe("plan limit refusals on cards and tiles", () => {
  it("shows a card's trial refusal as the notice, without Try again", () => {
    render(
      <PlanLimitRefusals>
        <QueryError
          message={trialExecutions}
          code="HQ_CLOUD_PLAN_EXECUTIONS_EXHAUSTED"
          onRetry={() => {}}
        />
      </PlanLimitRefusals>,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "Your free trial's query executions are used up.",
    );
    expect(screen.getByRole("link", { name: "Book a call to extend" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("leaves every other failure to the card", () => {
    render(
      <PlanLimitRefusals>
        <QueryError message="This query took too long." onRetry={() => {}} />
      </PlanLimitRefusals>,
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Book a call to extend" })).toBeNull();
  });
});
