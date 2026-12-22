import { describe, expect, it } from "vitest";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import {
  measureCheckFingerprint,
  type MeasureCheck,
} from "@hypequery/onboard-engine/measure-checks";
import type { OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
import type { NumberFinding } from "@/lib/semantic-draft/evidence/number-findings";
import { draftChecks, draftMeasureConfidence } from "./measure-confidence-draft";
import { measureConfirmationFingerprint } from "../checks/measure-confirmations";
import type { PublicationSelection } from "../eligibility/partial-selection";

const contract = prepareProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      description: "Orders.",
      source: "orders",
      tenant: { kind: "not-required" },
      dimensions: [],
      filters: [],
      relationships: [],
      measures: ["revenue", "orders", "returns"].map((name) => ({
        name,
        aggregation: "sum",
        field: "amount",
        filters: [],
        label: name,
        description: `The ${name} measure.`,
      })),
    },
  ],
}).contract;
const base = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "orders",
      comment: "",
      supported: true,
      engine: "MergeTree",
      columns: [{ name: "amount", type: "UInt64", comment: "", supported: true }],
    },
  ],
} as unknown as DiscoveredSchema;
const fingerprint = measureCheckFingerprint(contract, base);
const cell = (measure: string, extra: Partial<MeasureCheck>) =>
  ({
    dataset: "orders",
    measure,
    check: "M2",
    applicable: true,
    outcome: "passed",
    reason: "Agree.",
    fingerprint,
    proof: { sql: "", result: {}, at: "" },
    ...extra,
  }) as MeasureCheck;
const held = (measure: string, reasons: string[], confirmable: boolean) => ({
  dataset: "orders",
  measure,
  reasons,
  issueIds: [],
  needsConfirmation: confirmable ? ["M2"] : [],
  confirmable,
});

describe("draftChecks", () => {
  it("reads a failed check once, in plain words", () => {
    const failed = cell("revenue", { outcome: "failed", reason: "Routes differ by 4%." });
    expect(
      draftChecks({ cells: [failed], held: held("revenue", ["M2: Routes differ by 4%."], false) }),
    ).toEqual([
      { kind: "failed", reason: "A second, independent calculation gives a different total." },
    ]);
  });

  it("tells unchecked holds from ones a confirmation can't clear", () => {
    expect(
      draftChecks({
        cells: [],
        held: held("revenue", ["M2: This engine needs a dedicated verifier."], true),
      }),
    ).toEqual([
      {
        kind: "unchecked",
        reason: "Table type can't be checked",
      },
    ]);
    expect(
      draftChecks({ cells: [], held: held("revenue", ["Amounts mix currencies."], false) }),
    ).toEqual([{ kind: "blocked", reason: "Amounts mix currencies." }]);
  });

  it("notes an accepted measure and a pass on a sample or one tenant", () => {
    expect(
      draftChecks({ cells: [], ready: { dataset: "orders", measure: "x", confirmed: ["M2"] } }),
    ).toEqual([
      {
        kind: "unchecked",
        reason: "Not checked automatically; accepted on your team's confirmation.",
      },
    ]);
    const passes = [
      cell("x", { scope: { kind: "sample", rows: 10000 } }),
      cell("x", { check: "M1", withinTenant: true }),
    ];
    // A sample shows the same structural mistakes as the whole table: it stands.
    expect(
      draftChecks({ cells: passes, ready: { dataset: "orders", measure: "x" } }).map(
        (signal) => signal.reason,
      ),
    ).toEqual(["Checked inside one customer's rows only, not every customer's."]);
    // Except on a table that keeps row versions, whose duplicates can sit outside it.
    expect(
      draftChecks({
        cells: passes,
        ready: { dataset: "orders", measure: "x" },
        versioned: true,
      }).map((signal) => signal.reason),
    ).toEqual([
      "Checked on a sample of about 10,000 rows of a table that keeps row versions; duplicates can sit outside it.",
      "Checked inside one customer's rows only, not every customer's.",
    ]);
  });
});

describe("draftMeasureConfidence", () => {
  const selection: PublicationSelection = {
    contract: null,
    ready: [
      { dataset: "orders", measure: "revenue" },
      { dataset: "orders", measure: "orders" },
    ],
    held: [held("returns", ["M2: This engine needs a dedicated verifier."], true)],
    blockingReasons: [],
  };
  const review = {
    dataset: "orders",
    measure: "orders",
    checks: [],
    fingerprint: measureConfirmationFingerprint(contract, base, "orders", "orders")!,
    userId: "member",
    at: "t",
  };
  const schema = {
    ...base,
    measureChecks: ["revenue", "orders"].map((measure) => cell(measure, {})),
    measureConfirmations: [review],
  } as DiscoveredSchema;
  const finding = {
    id: "f",
    kind: "mixed-units",
    table: "orders",
    measures: ["orders.revenue"],
    summary: "`amount` mixes 3 currencies",
    effect: "",
    addressed: false,
  } as NumberFinding;
  const assumption = {
    kind: "assumption",
    logicalKey: "decision:x",
    claim: "Returns are negative amounts.",
    status: "active",
    appliesTo: { tables: [], measures: ["orders.returns"] },
  } as unknown as OnboardingEntry;

  it("scores each measure and marks a current review", () => {
    const scores = draftMeasureConfidence({
      contract,
      schema,
      selection,
      ledger: [assumption],
      findings: [finding],
    });
    expect(scores).toEqual([
      {
        dataset: "orders",
        measure: "revenue",
        confirmable: true,
        level: "needs-review",
        reasons: ["amount mixes 3 currencies"],
      },
      {
        dataset: "orders",
        measure: "orders",
        confirmable: true,
        level: "high",
        reasons: [],
        reviewed: true,
      },
      {
        dataset: "orders",
        measure: "returns",
        confirmable: true,
        level: "review-suggested",
        reasons: [
          "Table type can't be checked",
          "Rests on an assumption: Returns are negative amounts.",
        ],
      },
    ]);
  });

  it("forgets a review once the measure changes", () => {
    const scores = draftMeasureConfidence({
      contract,
      schema: { ...schema, measureConfirmations: [{ ...review, fingerprint: "old" }] },
      selection,
      ledger: [],
      findings: [],
    });
    expect(scores[1]!.reviewed).toBeUndefined();
  });

  it("scores a held measure an Owner or Admin confirmed as high (Confirm as correct)", () => {
    const confirmed = {
      ...review,
      measure: "returns",
      checks: ["M2"],
      fingerprint: measureConfirmationFingerprint(contract, base, "orders", "returns")!,
      userId: "owner",
      byAdmin: true,
    };
    const score = (byAdmin: boolean) =>
      draftMeasureConfidence({
        contract,
        schema: {
          ...schema,
          measureConfirmations: [{ ...confirmed, ...(byAdmin ? {} : { byAdmin: undefined }) }],
        },
        selection,
        ledger: [],
        findings: [],
      }).find((item) => item.measure === "returns")!;
    expect(score(true)).toMatchObject({
      level: "high",
      reasons: ["Confirmed by an Owner or Admin."],
    });
    expect(score(false).level).not.toBe("high");
  });
});
