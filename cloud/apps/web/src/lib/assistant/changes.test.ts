import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import { EMPTY_CONTRACT } from "@/lib/semantic-draft/tools/tools";
import {
  applyProposal,
  decideChanges,
  decisionNote,
  proposalApplied,
  pruneChangeSets,
  stagedContract,
  turnChanges,
} from "./changes";
import type { ThreadEntry, TurnChanges } from "./threads";
import { upgradeContract2To3 } from "@/lib/contracts";

const measure = (name: string) => ({
  name,
  aggregation: "sum",
  field: "amount",
  filters: [],
  label: name,
  description: name,
});
const contract = (measures: string[]): ProtocolDeploymentContract =>
  ({
    ...EMPTY_CONTRACT,
    datasets: [
      {
        name: "orders",
        source: "orders",
        dimensions: [],
        measures: measures.map(measure),
        filters: [],
        relationships: [],
      },
    ],
  }) as unknown as ProtocolDeploymentContract;
const turn = (changes: TurnChanges): ThreadEntry => ({
  kind: "turn",
  user: "x",
  replies: [],
  steps: [],
  changes,
  at: "2026-10-18T00:00:00.000Z",
});

describe("assistant proposals", () => {
  const base = contract(["revenue"]);
  const first = contract(["revenue", "refunds"]);
  const second = contract(["revenue", "refunds", "net_revenue"]);

  it("stages each pending proposal on top of the draft, in order", () => {
    const entries = [
      turn({ before: base, after: first, status: "pending" }),
      turn({ before: first, after: second, status: "pending" }),
      turn({ before: base, after: contract(["revenue", "tax"]), status: "rejected" }),
    ];
    const staged = stagedContract(base, entries);
    expect(staged.datasets[0]!.measures.map((item) => item.name)).toEqual([
      "revenue",
      "refunds",
      "net_revenue",
    ]);
  });

  it("applies a proposal without the rows the member rejected", () => {
    const next = applyProposal(
      base,
      { before: base, after: contract(["revenue", "refunds", "tax"]) },
      new Set(["orders\nmeasure\ntax"]),
    );
    expect(typeof next !== "string" && next.datasets[0]!.measures.map((item) => item.name)).toEqual(
      ["revenue", "refunds"],
    );
  });

  it("refuses a row whose item was edited since it was proposed", () => {
    // The member edited revenue in the Data Model after the assistant proposed changing it.
    const edited = {
      ...base,
      datasets: [{ ...base.datasets[0]!, measures: [{ ...measure("revenue"), field: "net" }] }],
    } as unknown as ProtocolDeploymentContract;
    const proposal = {
      before: base,
      after: {
        ...base,
        datasets: [{ ...base.datasets[0]!, measures: [{ ...measure("revenue"), field: "gross" }] }],
      } as unknown as ProtocolDeploymentContract,
    };
    expect(applyProposal(edited, proposal)).toMatch(/changed since the assistant proposed/);
    // Edits to other items don't stop it.
    expect(typeof applyProposal(contract(["revenue", "tax"]), proposal)).not.toBe("string");
  });

  it("refuses a stacked proposal applied before the one it builds on", () => {
    // P2 changes refunds, which only P1 (still pending) adds.
    const changedRefunds = {
      ...first,
      datasets: [
        {
          ...first.datasets[0]!,
          measures: [measure("revenue"), { ...measure("refunds"), field: "refund_amount" }],
        },
      ],
    } as unknown as ProtocolDeploymentContract;
    expect(applyProposal(base, { before: first, after: changedRefunds })).toMatch(
      /changed since the assistant proposed/,
    );
    const afterFirst = applyProposal(base, { before: base, after: first });
    expect(typeof afterFirst).not.toBe("string");
    expect(
      typeof applyProposal(afterFirst as ProtocolDeploymentContract, {
        before: first,
        after: changedRefunds,
      }),
    ).not.toBe("string");
  });

  it("tells the model each decision once", () => {
    const entries = [
      turn({ before: base, after: first, status: "applied" }),
      turn({
        before: first,
        after: contract(["revenue", "refunds", "net_revenue", "tax"]),
        status: "partial",
        rejected: ["orders\nmeasure\ntax"],
      }),
      turn({ before: base, after: first, status: "applied", auto: true }),
      turn({ before: base, after: first, status: "pending" }),
    ];
    const told = decisionNote(entries);
    expect(told.note).toBe(
      "[Since your last reply the user applied your proposed changes (orders.refunds); then applied orders.net_revenue and rejected orders.tax.]",
    );
    expect(decisionNote(told.entries).note).toBeNull();
  });

  it("names every row of a rejected change set", () => {
    const told = decisionNote([turn({ before: base, after: first, status: "rejected" })]);
    expect(told.note).toBe(
      "[Since your last reply the user rejected your proposed changes (orders.refunds).]",
    );
  });

  it("keeps contracts only for the newest decided change sets, and every pending one", () => {
    const entries = [
      turn({ before: base, after: first, status: "pending" }),
      turn({ before: base, after: first, status: "applied" }),
      turn({ before: base, after: first, status: "rejected" }),
      turn({ before: base, after: first, status: "applied" }),
    ];
    const pruned = pruneChangeSets(entries, 2);
    expect(pruned.map((entry) => (entry.kind === "turn" ? entry.changes?.status : null))).toEqual([
      "pending",
      undefined,
      "rejected",
      "applied",
    ]);
  });

  describe("a change set's lifecycle", () => {
    const both = contract(["revenue", "refunds", "tax"]);
    const pending = turnChanges(base, both, "ask");
    const key = (name: string) => `orders\nmeasure\n${name}`;

    it("starts pending with approval on, applied with auto-apply", () => {
      expect(pending).toEqual({ before: base, after: both, status: "pending" });
      expect(turnChanges(base, both, "auto")).toEqual({
        before: base,
        after: both,
        status: "applied",
        auto: true,
      });
    });

    it("goes from pending to applied, partial or rejected, once", () => {
      const applied = decideChanges(pending, {
        action: "apply",
        after: both,
        rejected: [],
        undoTo: base,
      });
      expect(applied).toEqual({
        ok: true,
        changes: { before: base, after: both, status: "applied", undoTo: base },
      });
      const partial = decideChanges(pending, {
        action: "apply",
        after: both,
        // A key the proposal doesn't have is ignored.
        rejected: [key("tax"), "nope"],
      });
      expect(partial).toEqual({
        ok: true,
        changes: { before: base, after: both, status: "partial", rejected: [key("tax")] },
      });
      expect(decideChanges(pending, { action: "reject" })).toEqual({
        ok: true,
        changes: { before: base, after: both, status: "rejected" },
      });
      // Decided already, or never waiting: no second decision.
      for (const decided of [applied, partial])
        if (decided.ok)
          expect(decideChanges(decided.changes, { action: "reject" })).toMatchObject({
            ok: false,
            status: 409,
          });
      expect(decideChanges(turnChanges(base, both, "auto"), { action: "reject" })).toMatchObject({
        ok: false,
        status: 409,
      });
    });

    it("refuses applying with every row left out: that is a rejection", () => {
      expect(
        decideChanges(pending, {
          action: "apply",
          after: both,
          rejected: [key("refunds"), key("tax")],
        }),
      ).toEqual({ ok: false, status: 400, error: "Choose at least one change to apply." });
    });

    it("tells when a proposal's chosen rows are already in the draft", () => {
      expect(proposalApplied(base, pending)).toBe(false);
      expect(proposalApplied(both, pending)).toBe(true);
      // Refunds applied, tax left out.
      expect(proposalApplied(first, pending, new Set([key("tax")]))).toBe(true);
      expect(proposalApplied(first, pending)).toBe(false);
    });

    it("keeps a stopped or failed turn's pending proposal staged for the next turn", () => {
      const stopped: ThreadEntry = {
        kind: "turn",
        user: "x",
        replies: [],
        steps: [],
        changes: turnChanges(base, first, "ask"),
        status: "stopped",
        at: "2026-10-18T00:00:00.000Z",
      };
      // Staged in the contract 3 shape drafts are edited in.
      expect(stagedContract(base, [stopped])).toEqual(upgradeContract2To3(first));
    });
  });
});
