import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  readThread: vi.fn(),
  claimTurn: vi.fn(),
  releaseTurn: vi.fn(),
  saveEntries: vi.fn(),
  loadOrCreateDraft: vi.fn(),
  saveDraftContract: vi.fn(),
  readManagedBy: vi.fn(),
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.authorize,
  draftErrorResponse: (error: unknown) => {
    throw error;
  },
  json: (body: unknown, status = 200) => Response.json(body, { status }),
}));
vi.mock("@/lib/assistant/threads", () => ({
  readThread: mocks.readThread,
  claimTurn: mocks.claimTurn,
  releaseTurn: mocks.releaseTurn,
  saveEntries: mocks.saveEntries,
  ClaimLostError: class extends Error {},
}));
vi.mock("@/lib/assistant/mode", () => ({ threadView: (thread: unknown) => thread }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  SemanticDraftConflictError: class extends Error {},
  loadOrCreateDraft: mocks.loadOrCreateDraft,
  readManagedBy: mocks.readManagedBy,
  saveDraftContract: mocks.saveDraftContract,
}));

import { EMPTY_CONTRACT } from "@/lib/semantic-draft/tools/tools";
import { POST } from "./route";

const THREAD = "22222222-2222-4222-8222-222222222222";
const CLAIM = new Date("2026-10-18T00:00:00.000Z");
const schema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "orders",
      comment: "",
      supported: true,
      columns: [{ name: "amount", type: "Float64", comment: "", supported: true }],
    },
  ],
};
const measure = (name: string) => ({
  name,
  aggregation: "sum",
  field: "amount",
  filters: [],
  label: name,
  description: `The ${name}.`,
  synonyms: [name],
});
const contract = (measures: string[]) =>
  ({
    ...EMPTY_CONTRACT,
    datasets: [
      {
        name: "orders",
        source: "orders",
        description: "Orders.",
        dimensions: [],
        measures: measures.map(measure),
        filters: [],
        relationships: [],
        endpoint: {
          access: { kind: "authenticated", roles: [], scopes: [] },
          tenant: { kind: "not-required" },
          path: "/api/analytics/datasets/orders/query",
        },
        tenant: { kind: "not-required" },
      },
    ],
  }) as unknown as ProtocolDeploymentContract;
const pending = {
  kind: "turn",
  user: "Add refunds and tax",
  replies: [],
  steps: [],
  at: "x",
  changes: {
    before: contract(["revenue"]),
    after: contract(["revenue", "refunds", "tax"]),
    status: "pending",
  },
};

const post = (body: unknown) =>
  POST(
    new Request(`https://cloud.test/api/assistant/threads/${THREAD}/changes`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ threadId: THREAD }) },
  );

describe("deciding a proposed change set", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.authorize.mockResolvedValue({
      target: { project: { id: "env" } },
      userId: "user",
    });
    mocks.readThread.mockResolvedValue({ id: THREAD, kind: "draft", draftId: "draft" });
    mocks.claimTurn.mockResolvedValue({ entries: [pending], claim: CLAIM });
    mocks.loadOrCreateDraft.mockResolvedValue({
      contract: contract(["revenue"]),
      schema,
      revision: 7,
      archived: false,
    });
  });

  it("applies the accepted rows under the draft's revision and records the decision", async () => {
    const response = await post({ entry: 0, action: "apply", reject: ["orders\nmeasure\ntax"] });
    expect(response.status).toBe(200);
    const [, saved, , draftId, revision] = mocks.saveDraftContract.mock.calls[0]!;
    expect(draftId).toBe("draft");
    expect(revision).toBe(7);
    expect(saved.datasets[0].measures.map((item: { name: string }) => item.name)).toEqual([
      "revenue",
      "refunds",
    ]);
    expect(mocks.saveEntries.mock.calls[0]![2][0].changes).toMatchObject({
      status: "partial",
      rejected: ["orders\nmeasure\ntax"],
    });
    expect(mocks.releaseTurn).toHaveBeenCalledOnce();
  });

  it("refuses applying no rows, ignores unknown row keys, and keeps code-owned drafts read-only", async () => {
    const none = await post({
      entry: 0,
      action: "apply",
      reject: ["orders\nmeasure\nrefunds", "orders\nmeasure\ntax"],
    });
    expect(none.status).toBe(400);
    expect((await post({ entry: 0, action: "apply", reject: ["nope"] })).status).toBe(200);
    expect(mocks.saveEntries.mock.calls[0]![2][0].changes.status).toBe("applied");
    mocks.readManagedBy.mockResolvedValueOnce("code");
    expect((await post({ entry: 0, action: "apply" })).status).toBe(409);
    expect(mocks.saveDraftContract).toHaveBeenCalledOnce();
  });

  it("writes the draft first, then records the decision with what undo restores", async () => {
    const order: string[] = [];
    mocks.saveEntries.mockImplementation(async () => void order.push("decision"));
    mocks.saveDraftContract.mockImplementation(async () => void order.push("draft"));
    expect((await post({ entry: 0, action: "apply" })).status).toBe(200);
    expect(order).toEqual(["draft", "decision"]);
    const [, , decided, claim] = mocks.saveEntries.mock.calls[0]!;
    expect(claim).toBe(CLAIM);
    expect(decided[0].changes.status).toBe("applied");
    expect(decided[0].changes.undoTo.datasets[0].measures).toHaveLength(1);
    expect(mocks.releaseTurn).toHaveBeenCalledWith(expect.anything(), THREAD, CLAIM);
  });

  it("records nothing when the draft write fails, so the set is still pending", async () => {
    mocks.saveDraftContract.mockRejectedValueOnce(new Error("connection lost"));
    await expect(post({ entry: 0, action: "apply" })).rejects.toThrow("connection lost");
    expect(mocks.saveEntries).not.toHaveBeenCalled();
    expect(mocks.releaseTurn).toHaveBeenCalledWith(expect.anything(), THREAD, CLAIM);
  });

  it("only records a set whose rows already reached the draft, without writing it again", async () => {
    // The draft write landed but recording the decision didn't: the draft is the source of truth.
    mocks.loadOrCreateDraft.mockResolvedValue({
      contract: contract(["revenue", "refunds", "tax"]),
      schema,
      revision: 8,
      archived: false,
    });
    expect((await post({ entry: 0, action: "apply" })).status).toBe(200);
    expect(mocks.saveDraftContract).not.toHaveBeenCalled();
    const changes = mocks.saveEntries.mock.calls[0]![2][0].changes;
    expect(changes.status).toBe("applied");
    // What the draft was before isn't known any more: undo goes back to the proposal's start.
    expect(changes).not.toHaveProperty("undoTo");
  });

  it("rejects without touching the draft", async () => {
    expect((await post({ entry: 0, action: "reject" })).status).toBe(200);
    expect(mocks.saveDraftContract).not.toHaveBeenCalled();
    expect(mocks.saveEntries.mock.calls[0]![2][0].changes.status).toBe("rejected");
  });

  it("refuses a decided set, a running turn, and a result that no longer checks out", async () => {
    mocks.claimTurn.mockResolvedValueOnce({
      entries: [{ ...pending, changes: { ...pending.changes, status: "applied" } }],
    });
    expect((await post({ entry: 0, action: "apply" })).status).toBe(409);
    mocks.claimTurn.mockResolvedValueOnce(null);
    expect((await post({ entry: 0, action: "apply" })).status).toBe(409);
    // An edited proposal referencing a column the table doesn't have fails gate 2.
    const edited = contract(["revenue", "refunds", "tax"]) as unknown as {
      datasets: { measures: { field: string }[] }[];
    };
    edited.datasets[0]!.measures[1]!.field = "missing";
    const refused = await post({ entry: 0, action: "apply", after: edited });
    expect(refused.status).toBe(422);
    expect(mocks.saveDraftContract).not.toHaveBeenCalled();
    expect(mocks.releaseTurn).toHaveBeenCalledTimes(2);
  });
});
