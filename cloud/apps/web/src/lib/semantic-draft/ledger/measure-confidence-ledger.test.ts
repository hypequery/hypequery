import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { ledgerContext, type OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import { assumptionsOf, ledgerChecks, ledgerMeasureConfidence } from "./measure-confidence-ledger";

const contract = {
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      relationships: [],
      measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
    },
  ],
} as unknown as ProtocolDeploymentContract;
const cell = (id: string, extra: Partial<OnboardingEntry> = {}): OnboardingEntry => ({
  id,
  logicalKey: `measure:orders.revenue:${id}`,
  kind: "fact",
  claim: "Routes agree.",
  evidence: "Server check.",
  confidence: "high",
  proof: { result: 1, at: "now" },
  impact: "",
  appliesTo: { tables: [], measures: ["orders.revenue"] },
  status: "active",
  fingerprint: "f",
  recordedAt: "now",
  check: { id, outcome: "passed" },
  ...extra,
});

describe("ledgerChecks", () => {
  it("reads full passes as nothing to say, and everything else as a reason", () => {
    expect(ledgerChecks([cell("M1"), cell("M2")])).toEqual([]);
    expect(ledgerChecks([])).toEqual([{ kind: "unchecked", reason: "Not checked automatically." }]);
    expect(
      ledgerChecks([
        cell("M1", { confidence: "medium" }),
        cell("M2", { check: { id: "M2", outcome: "skipped" } }),
        cell("S1", { check: { id: "S1", outcome: "failed" } }),
      ]).map((signal) => signal.kind),
    ).toEqual(["partial", "unchecked", "failed"]);
  });

  it("counts recorded assumptions, not a member's statements about a number", () => {
    const assumed = (logicalKey: string) =>
      cell("x", { kind: "assumption", logicalKey, claim: logicalKey, check: undefined });
    expect(
      assumptionsOf([assumed("decision:issue"), assumed("number-check:orders.revenue")]),
    ).toEqual(["decision:issue"]);
  });
});

describe("Published chat caveats", () => {
  it("states the level and reasons for a measure below High", () => {
    const sampled = [cell("M1"), cell("M2", { confidence: "medium" })];
    expect(ledgerMeasureConfidence(sampled, contract)[0]).toMatchObject({
      level: "review-suggested",
    });
    const [context] = ledgerContext(sampled, contract);
    expect(context?.confidence).toBe("medium");
    expect(context?.caveats[0]).toBe(
      "Review suggested: Checked on part of the data only (a sample, or one customer's rows).",
    );
  });

  it("says nothing extra for a fully checked measure", () => {
    const [context] = ledgerContext([cell("M1"), cell("M2")], contract);
    expect(context?.confidence).toBe("high");
    expect(context?.caveats).toEqual([]);
  });

  it("reads a failed check as Needs review and low confidence", () => {
    const [context] = ledgerContext(
      [cell("M1"), cell("M2", { check: { id: "M2", outcome: "failed" } })],
      contract,
    );
    expect(context?.confidence).toBe("low");
    expect(context?.caveats[0]).toBe(
      "Needs review: A second, independent calculation gives a different total.",
    );
  });
});
