import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  active: vi.fn(),
  version: vi.fn(),
  ledger: vi.fn(),
}));

vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.active,
}));
vi.mock("@/lib/deployments/versions", () => ({ getCurrentPublishedVersion: mocks.version }));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({
  readPublishedLedger: mocks.ledger,
}));
// Production chat never reads a draft's profile: the store must not be loaded at all.
vi.mock("@/lib/semantic-draft/draft/store", () => {
  throw new Error("Production chat must not read draft profiles.");
});

import { publishedMode } from "./mode";

const target = { project: { id: "project-1" }, target: {} } as never;

describe("Production chat's business context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.version.mockResolvedValue({ currentVersion: "v2" });
    mocks.ledger.mockResolvedValue([]);
  });

  it("is the live release's, whoever published it", async () => {
    const live = Promise.resolve({
      deployment: { kind: "hypequery-deployment", version: 2, datasets: [] },
      activationRevision: "revision-2",
      releaseIdentity: "release-2",
      businessContext: {
        kind: "hypequery-business-context",
        version: 1,
        summary: "Grocery delivery",
        glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }],
      },
    });

    const mode = await publishedMode(target, live as never);

    if (mode.kind !== "published") throw new Error("Expected Production mode");
    expect(mode.businessProfile).toEqual({
      summary: "Grocery delivery",
      glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }],
    });
    expect(mocks.ledger).toHaveBeenCalledWith("project-1", "release-2");
  });

  it("is empty for a release without context, and with nothing live", async () => {
    const withoutContext = Promise.resolve({
      deployment: { kind: "hypequery-deployment", version: 2, datasets: [] },
      activationRevision: "revision-1",
      releaseIdentity: "release-1",
    });
    for (const live of [withoutContext, Promise.resolve(undefined)]) {
      const mode = await publishedMode(target, live as never);
      if (mode.kind !== "published") throw new Error("Expected Production mode");
      expect(mode.businessProfile).toEqual({});
    }
  });
});
