import { describe, expect, it, vi } from "vitest";

const eligibility = vi.hoisted(() => vi.fn());
vi.mock("../eligibility/publication-eligibility", () => ({ publicationEligibility: eligibility }));
vi.mock("./publish", () => ({
  draftIdentityOf: (contract: { id: string }) => contract.id,
}));

import { publicationPlan } from "./publication-plan";

const draft = { contract: { id: "whole", datasets: [] } } as never;
const production = { id: "live" } as never;

describe("what a draft can publish before the first publish", () => {
  it("publishes the whole draft when every measure passes", () => {
    eligibility.mockReset();
    eligibility.mockReturnValue({ contract: { id: "whole" }, held: [], blockingReasons: [] });
    const plan = publicationPlan(draft, [], null);
    expect(plan).toMatchObject({ whole: true, readyOnly: false, releaseIdentity: "whole" });
    expect(eligibility).toHaveBeenCalledTimes(1);
  });

  it("offers the ready measures when some are held", () => {
    eligibility.mockReset();
    eligibility.mockReturnValue({ contract: { id: "ready" }, held: [{}], blockingReasons: [] });
    const plan = publicationPlan(draft, [], null);
    expect(plan).toMatchObject({ whole: false, readyOnly: true, releaseIdentity: "ready" });
    expect(plan.held).toHaveLength(1);
  });

  it("offers nothing when no measure is ready", () => {
    eligibility.mockReset();
    eligibility.mockReturnValue({ contract: null, held: [{}], blockingReasons: ["Fix it."] });
    const plan = publicationPlan(draft, [], null);
    expect(plan).toMatchObject({ whole: false, readyOnly: false, releaseIdentity: null });
  });
});

describe("what a draft can publish once the project has published", () => {
  it("publishes the whole draft whatever is unverified, and reports it", () => {
    eligibility.mockReset();
    eligibility.mockReturnValue({
      contract: null,
      held: [{ measure: "mrr" }],
      blockingReasons: [],
    });
    const plan = publicationPlan(draft, [], production);
    expect(plan).toMatchObject({
      whole: true,
      readyOnly: false,
      releaseIdentity: "whole",
      held: [],
    });
    expect(plan.eligibility.contract).toBe((draft as { contract: unknown }).contract);
    expect(plan.unverified).toEqual([{ measure: "mrr" }]);
  });
});
