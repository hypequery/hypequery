import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readOrganizationPlan: vi.fn(),
  aiCreditUsedMicros: vi.fn(),
  /** What each `select … where` resolves to, in order. */
  counts: [] as number[],
  where: vi.fn(),
}));

vi.mock("./organization-plan", () => ({ readOrganizationPlan: mocks.readOrganizationPlan }));
vi.mock("./ai-credit-store", () => ({ aiCreditUsedMicros: mocks.aiCreditUsedMicros }));
vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: (condition: unknown) => {
          mocks.where(condition);
          return Promise.resolve([{ projects: mocks.counts[0], seats: mocks.counts.shift() }]);
        },
      }),
    }),
  },
}));

import { PLAN_CATALOG, type OrganizationPlan } from "./plan-catalog";
import { checkAiCredit, checkProjectAllowance, checkSeatAllowance } from "./plan-enforcement";

const now = new Date("2026-11-20T12:00:00Z");
const onPlan = (plan: OrganizationPlan, trialEndsAt: Date | null = null) =>
  mocks.readOrganizationPlan.mockResolvedValue({
    plan,
    allowances: PLAN_CATALOG[plan],
    trialEndsAt,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.counts = [];
  onPlan("beta");
});

describe("AI credit admission", () => {
  it("refuses a trial at $5 of provider cost over the organisation's life", async () => {
    mocks.aiCreditUsedMicros.mockResolvedValue(4_999_999);
    expect(await checkAiCredit("org-1", now)).toBeNull();
    expect(mocks.aiCreditUsedMicros).toHaveBeenCalledWith("org-1", null, null);
    mocks.aiCreditUsedMicros.mockResolvedValue(5_000_000);
    expect(await checkAiCredit("org-1", now)).toMatchObject({
      code: "HQ_CLOUD_PLAN_AI_CREDIT_EXHAUSTED",
      plan: "beta",
      period: "trial",
      resetsAt: null,
    });
  });

  it("refuses a trial whose days are over, whatever credit is left", async () => {
    mocks.aiCreditUsedMicros.mockResolvedValue(0);
    onPlan("beta", new Date("2026-11-20T12:00:01Z"));
    expect(await checkAiCredit("org-1", now)).toBeNull();
    onPlan("beta", now);
    expect(await checkAiCredit("org-1", now)).toMatchObject({
      code: "HQ_CLOUD_PLAN_TRIAL_ENDED",
      plan: "beta",
    });
  });

  it("reads a paid plan's month, and doesn't hold it to the trial's total", async () => {
    onPlan("starter");
    // $30 over the organisation's life, $10 this month: inside Build's $25 a month.
    mocks.aiCreditUsedMicros.mockImplementation(async (_org, from) =>
      from === null ? 30_000_000 : 10_000_000,
    );
    expect(await checkAiCredit("org-1", now)).toBeNull();
    expect(mocks.aiCreditUsedMicros).toHaveBeenCalledWith(
      "org-1",
      new Date("2026-11-01T00:00:00Z"),
      new Date("2026-12-01T00:00:00Z"),
    );
    mocks.aiCreditUsedMicros.mockResolvedValue(25_000_000);
    expect(await checkAiCredit("org-1", now)).toMatchObject({
      plan: "starter",
      period: "month",
      resetsAt: new Date("2026-12-01T00:00:00Z"),
    });
    // A new month starts from nothing.
    mocks.aiCreditUsedMicros.mockResolvedValue(0);
    expect(await checkAiCredit("org-1", new Date("2026-12-01T00:00:00Z"))).toBeNull();
  });
});

describe("project allowance", () => {
  it("lets a trial or Build have one project and Scale any number", async () => {
    mocks.counts = [0];
    expect(await checkProjectAllowance("org-1", now)).toBeNull();
    mocks.counts = [1];
    expect(await checkProjectAllowance("org-1", now)).toMatchObject({
      code: "HQ_CLOUD_PLAN_PROJECT_LIMIT",
    });
    // Already past it (created before the limit): still no more.
    onPlan("starter");
    mocks.counts = [3];
    expect(await checkProjectAllowance("org-1", now)).toMatchObject({ plan: "starter" });
    onPlan("pro");
    mocks.counts = [40];
    expect(await checkProjectAllowance("org-1", now)).toBeNull();
    expect(mocks.where).toHaveBeenCalledTimes(3);
  });
});

describe("seat allowance", () => {
  it("counts members and pending invitations against a trial's five seats", async () => {
    mocks.counts = [3, 1];
    expect(await checkSeatAllowance("org-1", { now })).toBeNull();
    mocks.counts = [3, 2];
    expect(await checkSeatAllowance("org-1", { now })).toMatchObject({
      code: "HQ_CLOUD_PLAN_SEAT_LIMIT",
      plan: "beta",
    });
    // An organisation already past its seats keeps them and can't add more.
    mocks.counts = [7, 0];
    expect(await checkSeatAllowance("org-1", { now })).not.toBeNull();
  });

  it("gives Build fifty seats and Scale unlimited", async () => {
    onPlan("starter");
    mocks.counts = [40, 9];
    expect(await checkSeatAllowance("org-1", { now })).toBeNull();
    mocks.counts = [40, 10];
    expect(await checkSeatAllowance("org-1", { now })).not.toBeNull();
    onPlan("pro");
    mocks.counts = [];
    expect(await checkSeatAllowance("org-1", { now })).toBeNull();
    expect(mocks.where).toHaveBeenCalledTimes(4);
  });
});
