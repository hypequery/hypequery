import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadOrCreateDraft: vi.fn(),
  saveDraftContract: vi.fn(),
  saveBusinessProfile: vi.fn(),
  ensureDraftThread: vi.fn(),
  claimTurn: vi.fn(),
  saveEntries: vi.fn(),
  releaseTurn: vi.fn(),
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.loadOrCreateDraft,
  saveDraftContract: mocks.saveDraftContract,
  saveBusinessProfile: mocks.saveBusinessProfile,
  SemanticDraftConflictError: class extends Error {},
}));
vi.mock("@/lib/contracts", async (original) => ({
  ...(await original<typeof import("@/lib/contracts")>()),
  prepareDraftContract: (contract: unknown) => contract,
}));
vi.mock("@hypequery/onboard-engine/endpoint-paths", () => ({
  withEndpointPaths: (contract: unknown) => contract,
}));
vi.mock("@/lib/semantic-draft/checks/gates", () => ({
  staticGates: () => [{ ok: true }, { ok: true }],
}));
vi.mock("./threads", () => ({
  ensureDraftThread: mocks.ensureDraftThread,
  claimTurn: mocks.claimTurn,
  saveEntries: mocks.saveEntries,
  releaseTurn: mocks.releaseTurn,
}));

import { decideChanges, PROFILE_ROW, profileApplied } from "./changes";
import { FixStagingError, applyFixToDraft, fixTurn, undoFixInDraft } from "./fixes";
import type { ThreadTurn } from "./threads";

const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      dimensions: [],
      measures: [
        { name: "gross_revenue", aggregation: "sum", label: "Gross revenue", filters: [] },
        { name: "net_revenue", aggregation: "sum", label: "Net revenue", filters: [] },
      ],
      filters: [],
      metrics: [],
      relationships: [],
    },
  ],
} as unknown as ProtocolDeploymentContract;

const draft = {
  deploymentDraftId: "draft-1",
  name: "plan-fixes",
  archived: false,
  contract,
  businessProfile: { glossary: [{ term: "Churn", meaning: "Cancelled." }] },
  revision: 4,
};
const source = { answerId: "toolu_1", recordId: "record-1", title: "Revenue by region" };

describe("fix change sets", () => {
  it("makes a glossary-only fix a pending set with a profile pair and no contract rows", () => {
    const turn = fixTurn({
      draft: { ...draft, contract },
      entries: [],
      fix: { target: "glossary", term: "Revenue", meaning: "Order revenue after refunds." },
      source: { ...source, cause: "glossary-missing" },
    }) as ThreadTurn;
    expect(turn.changes).toMatchObject({ status: "pending", before: contract, after: contract });
    expect(turn.changes?.profileAfter?.glossary?.map((entry) => entry.term)).toEqual([
      "Churn",
      "Revenue",
    ]);
    expect(turn.fix).toMatchObject({ answerId: "toolu_1", cause: "Glossary missing or ambiguous" });
  });

  it("makes a field-metadata fix a contract change set with no profile pair", () => {
    const turn = fixTurn({
      draft,
      entries: [],
      fix: {
        target: "field-metadata",
        dataset: "orders",
        field: "net_revenue",
        synonyms: ["revenue"],
      },
      source,
    }) as ThreadTurn;
    expect(turn.changes?.profileAfter).toBeUndefined();
    expect(turn.changes?.after.datasets[0]!.measures[1]).toMatchObject({ synonyms: ["revenue"] });
  });

  it("refuses a fix that changes nothing", () => {
    expect(
      fixTurn({
        draft,
        entries: [],
        fix: { target: "field-metadata", dataset: "orders", field: "missing" },
        source,
      }),
    ).toBe("This fix changes nothing a draft holds.");
  });

  it("decides a profile pair like any row, and applies only what it changed", () => {
    const turn = fixTurn({
      draft,
      entries: [],
      fix: { target: "glossary", term: "Revenue", meaning: "After refunds." },
      source,
    }) as ThreadTurn;
    const applied = decideChanges(turn.changes!, {
      action: "apply",
      after: contract,
      rejected: [],
    });
    expect(applied).toMatchObject({ ok: true, changes: { status: "applied" } });
    // Leaving out the only row is a rejection, which the member chooses as one.
    expect(
      decideChanges(turn.changes!, { action: "apply", after: contract, rejected: [PROFILE_ROW] }),
    ).toMatchObject({ ok: false, status: 400 });
    // A Documents edit made meanwhile stays.
    const now = profileApplied(
      { glossary: [{ term: "Churn", meaning: "Edited in Documents." }] },
      turn.changes!,
    );
    expect(now.glossary).toEqual([
      { term: "Churn", meaning: "Edited in Documents." },
      { term: "Revenue", meaning: "After refunds." },
    ]);
  });
});

describe("applyFixToDraft", () => {
  const target = { project: { id: "project-1" } } as never;
  const glossary = { target: "glossary", term: "Revenue", meaning: "After refunds." } as const;
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.loadOrCreateDraft.mockResolvedValue(draft);
    mocks.ensureDraftThread.mockResolvedValue({ id: "thread-1" });
    mocks.claimTurn.mockResolvedValue({ entries: [], claim: new Date(0) });
    mocks.releaseTurn.mockResolvedValue(undefined);
    mocks.saveEntries.mockResolvedValue(undefined);
  });

  it("saves the fix into the chosen draft and records it as applied in its chat", async () => {
    const applied = await applyFixToDraft({
      target,
      userId: "user-1",
      draftId: "draft-1",
      fix: glossary,
      source,
    });
    expect(applied).toEqual({
      draftId: "draft-1",
      draftName: "plan-fixes",
      threadId: "thread-1",
      applied: true,
      revision: 5,
    });
    expect(mocks.loadOrCreateDraft).toHaveBeenCalledWith(target, "user-1", "draft-1");
    // A glossary-only fix writes the profile, at the revision it read.
    expect(mocks.saveDraftContract).not.toHaveBeenCalled();
    expect(mocks.saveBusinessProfile.mock.calls[0]![0]).toBe("project-1");
    expect(mocks.saveBusinessProfile.mock.calls[0]![4]).toBe(4);
    const [, , entries, claim] = mocks.saveEntries.mock.calls[0]!;
    expect(entries.at(-1).changes.status).toBe("applied");
    expect(entries.at(-1).replies[0]).toContain("Saved into this draft");
    expect(claim).toEqual(new Date(0));
    expect(mocks.releaseTurn).toHaveBeenCalled();
  });

  it("writes a field fix to the contract, then nothing else", async () => {
    const applied = await applyFixToDraft({
      target,
      userId: "user-1",
      draftId: "draft-1",
      fix: { target: "field-metadata", dataset: "orders", field: "net_revenue", synonyms: ["net"] },
      source,
    });
    expect(applied.revision).toBe(5);
    expect(mocks.saveDraftContract).toHaveBeenCalledTimes(1);
    expect(mocks.saveBusinessProfile).not.toHaveBeenCalled();
  });

  it("refuses while the draft's assistant is replying, and a fix already in it", async () => {
    mocks.claimTurn.mockResolvedValue(null);
    await expect(
      applyFixToDraft({ target, userId: "user-1", draftId: "draft-1", fix: glossary, source }),
    ).rejects.toBeInstanceOf(FixStagingError);
    await expect(
      applyFixToDraft({
        target,
        userId: "user-1",
        draftId: "draft-1",
        fix: { target: "convention", text: "x" },
        source,
      }).then(() =>
        applyFixToDraft({
          target,
          userId: "user-1",
          draftId: "draft-1",
          fix: { target: "glossary", term: "Churn", meaning: "Cancelled." },
          source,
        }),
      ),
    ).rejects.toThrow(FixStagingError);
    expect(mocks.saveEntries).not.toHaveBeenCalled();
  });

  it("hands a model change to the draft's assistant instead of applying it", async () => {
    const applied = await applyFixToDraft({
      target,
      userId: "user-1",
      draftId: "draft-1",
      fix: { target: "model", request: "Add net revenue after refunds." },
      source,
    });
    expect(applied.applied).toBe(false);
    expect(mocks.claimTurn).not.toHaveBeenCalled();
  });
});

describe("undoFixInDraft", () => {
  const target = { project: { id: "project-1" } } as never;
  const appliedEntry = {
    kind: "turn",
    user: "Fix",
    replies: ["Saved."],
    steps: [],
    fix: { answerId: "toolu_1", recordId: "record-1" },
    changes: {
      before: contract,
      after: contract,
      status: "applied",
      profileBefore: { glossary: [] },
      profileAfter: { glossary: [{ term: "Revenue", meaning: "After refunds." }] },
    },
  };
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.loadOrCreateDraft.mockResolvedValue({ ...draft, revision: 5 });
    mocks.ensureDraftThread.mockResolvedValue({ id: "thread-1" });
    mocks.claimTurn.mockResolvedValue({ entries: [appliedEntry], claim: new Date(0) });
    mocks.releaseTurn.mockResolvedValue(undefined);
  });

  it("puts the draft back and marks the set undone", async () => {
    await undoFixInDraft({
      target,
      userId: "user-1",
      draftId: "draft-1",
      answerId: "toolu_1",
      revision: 5,
    });
    expect(mocks.saveBusinessProfile).toHaveBeenCalledWith(
      "project-1",
      { glossary: [] },
      "user-1",
      "draft-1",
      5,
    );
    const [, , entries] = mocks.saveEntries.mock.calls[0]!;
    expect(entries[0].changes.status).toBe("rejected");
    expect(entries[0].replies.at(-1)).toBe("Undone from the answer's explanation.");
  });

  it("refuses once the draft has changed since", async () => {
    await expect(
      undoFixInDraft({
        target,
        userId: "user-1",
        draftId: "draft-1",
        answerId: "toolu_1",
        revision: 4,
      }),
    ).rejects.toThrow("The draft has changed since");
    expect(mocks.saveBusinessProfile).not.toHaveBeenCalled();
  });
});
