import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  held: vi.fn(),
  fingerprint: vi.fn(),
  admin: vi.fn(),
}));
vi.mock("@/lib/organizations/member-role", () => ({ isProjectOwnerOrAdmin: mocks.admin }));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({ readDraftLedger: async () => [] }));
vi.mock("../draft/store", () => ({ saveMeasureConfirmations: mocks.save }));
vi.mock("../eligibility/publication-eligibility", () => ({
  publicationEligibility: () => ({ held: mocks.held() }),
}));
vi.mock("../checks/measure-confirmations", () => ({
  measureConfirmationFingerprint: mocks.fingerprint,
}));
import { confirmDraftMeasures } from "./confirm-measures";

const draft = {
  projectId: "p",
  deploymentDraftId: "d",
  contract: {},
  schema: {
    measureConfirmations: [
      { dataset: "events", measure: "count", checks: [], fingerprint: "f", userId: "u", at: "" },
    ],
  },
} as never;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.fingerprint.mockImplementation((_c, _s, dataset: string) =>
    dataset === "gone" ? null : `fp-${dataset}`,
  );
});

describe("confirming measures", () => {
  it("records what may be confirmed in one write, and says why the rest can't be", async () => {
    mocks.held.mockReturnValue([
      {
        dataset: "events",
        measure: "revenue",
        reasons: ["M2: This check exceeds the verification read limits."],
        needsConfirmation: ["M2"],
        confirmable: true,
      },
      {
        dataset: "events",
        measure: "sessions",
        reasons: ["M1: The verification routes disagree; review the measured difference."],
        needsConfirmation: [],
        confirmable: false,
      },
    ]);
    const outcome = await confirmDraftMeasures({
      draft,
      userId: "member",
      measures: [
        { dataset: "events", measure: "revenue" },
        { dataset: "events", measure: "sessions" },
        { dataset: "events", measure: "users" },
        { dataset: "gone", measure: "x" },
      ],
    });
    expect(outcome.confirmed).toEqual([
      { dataset: "events", measure: "revenue", checks: ["M2"] },
      // Passes already: recorded as reviewed ("Looks right"), confirming no checks.
      { dataset: "events", measure: "users", checks: [] },
    ]);
    expect(outcome.refused).toEqual([
      { dataset: "events", measure: "sessions", reason: "Two calculations disagree" },
      { dataset: "gone", measure: "x", reason: "Not in the draft" },
    ]);
    expect(mocks.save).toHaveBeenCalledOnce();
    const [, saved] = mocks.save.mock.calls[0]!;
    expect(
      saved.map((item: { measure: string; userId: string }) => [item.measure, item.userId]),
    ).toEqual([
      ["count", "u"],
      ["revenue", "member"],
      ["users", "member"],
    ]);
  });

  it("records that an Owner or Admin confirmed, so it counts as verification", async () => {
    mocks.held.mockReturnValue([]);
    mocks.admin.mockResolvedValue(true);
    await confirmDraftMeasures({
      draft,
      userId: "owner",
      measures: [{ dataset: "events", measure: "users" }],
    });
    expect(mocks.admin).toHaveBeenCalledWith("p", "owner");
    const [, saved] = mocks.save.mock.calls[0]!;
    expect(saved.at(-1)).toMatchObject({ measure: "users", userId: "owner", byAdmin: true });
    // A Developer's confirmation, before, stays as it was.
    expect(saved[0]).not.toHaveProperty("byAdmin");
  });

  it("keeps an Owner's or Admin's acceptance as unverified unverified", async () => {
    mocks.held.mockReturnValue([]);
    mocks.admin.mockResolvedValue(true);
    await confirmDraftMeasures({
      draft,
      userId: "owner",
      measures: [{ dataset: "events", measure: "users" }],
      asVerified: false,
    });
    const [, saved] = mocks.save.mock.calls[0]!;
    expect(saved.at(-1)).toMatchObject({ measure: "users", userId: "owner" });
    expect(saved.at(-1)).not.toHaveProperty("byAdmin");
  });

  it("writes nothing when nothing may be confirmed", async () => {
    mocks.held.mockReturnValue([
      {
        dataset: "events",
        measure: "sessions",
        reasons: [],
        needsConfirmation: [],
        confirmable: false,
      },
    ]);
    const outcome = await confirmDraftMeasures({
      draft,
      userId: "member",
      measures: [{ dataset: "events", measure: "sessions" }],
    });
    expect(outcome.confirmed).toEqual([]);
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
