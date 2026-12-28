// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JoinDecision, pendingJoins } from "./join-candidates";
import type { JoinCandidate } from "@hypequery/onboard-engine/join-candidates";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
const candidate = {
  id: "a".repeat(64),
  child: { table: "orders", column: "customer_id" },
  parent: { table: "customers", column: "id" },
  outcome: "proposed",
  reason: "Bounded measured overlap",
  containment: 0.75,
  parentUniqueness: 1,
  cardinality: "N:1",
  scope: { kind: "bounded-rows", maxRows: 10000 },
  proof: {
    sql: "SELECT 'customer-only-query-proof'",
    result: { matched_keys: 30 },
    at: "2026-10-24T00:00:00Z",
  },
};
const ended = vi.fn();
const model = (changes: Record<string, unknown> = {}) =>
  ({
    state: {
      deploymentDraftId: "draft",
      revision: 4,
      schema: {
        joinCandidates: {
          candidates: [candidate],
          queries: 1,
          omitted: 2,
          at: "2026-10-24T00:00:00Z",
        },
      },
    },
    busy: false,
    readOnly: false,
    reload: vi.fn(),
    beginBusy: vi.fn(() => ended),
    ...changes,
  }) as unknown as DraftWorkingCopy;
afterEach(() => {
  cleanup();
  ended.mockClear();
  vi.unstubAllGlobals();
});
describe("customer relationship proposal review", () => {
  it("shows containment/scope/proof without applying anything automatically, then requires an explicit click", async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ revision: 5 }));
    vi.stubGlobal("fetch", fetch);
    const working = model();
    render(
      <JoinDecision
        model={working}
        candidate={candidate as unknown as JoinCandidate}
        index={2}
        total={3}
      />,
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.getByText("Join orders to customers?")).toBeTruthy();
    expect(screen.getByText("3 of 3")).toBeTruthy();
    expect(screen.getByText(/75% of sampled keys match/)).toBeTruthy();
    // Laid out and coloured as SQL, so the proof spans several elements.
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "CODE" &&
          (element.textContent ?? "").includes("'customer-only-query-proof'"),
      ),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Add join" }));
    await waitFor(() => expect(working.reload).toHaveBeenCalledTimes(1));
    expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({
      action: "accept",
      revision: 4,
      candidateId: candidate.id,
    });
    expect(working.beginBusy).toHaveBeenCalledOnce();
    expect(ended).toHaveBeenCalledOnce();
  });
  it("reloads fresh failed acceptance evidence and keeps its explicit error visible", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ error: "J1 fan-out changed the rows" }, { status: 422 }),
        ),
    );
    const working = model();
    render(
      <JoinDecision
        model={working}
        candidate={candidate as unknown as JoinCandidate}
        index={0}
        total={1}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Add join" }));
    expect((await screen.findByRole("alert")).textContent).toContain("J1 fan-out");
    expect(working.reload).toHaveBeenCalledTimes(1);
  });
  it("asks only proposals that are still undecided", () => {
    const decided = { ...candidate, id: "b".repeat(64), decision: { kind: "accepted" } };
    const rejected = { ...candidate, id: "c".repeat(64), outcome: "rejected" };
    const state = {
      schema: { joinCandidates: { candidates: [candidate, decided, rejected] } },
    } as unknown as DraftState;
    expect(pendingJoins(state).map((item) => item.id)).toEqual([candidate.id]);
  });
});
