import { describe, expect, it } from "vitest";
import { validateProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { applyIssueAnswers, onboardingIssues } from "../issues/issues";
import { draftLedgerEntries, schemaFingerprint } from "./ledger-records";
import { ledgerContext, type OnboardingEntry } from "./ledger";
import {
  measureCheckFingerprint,
  type MeasureCheck,
} from "@hypequery/onboard-engine/measure-checks";

const contract = validateProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      dimensions: [],
      measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
      filters: [],
      relationships: [],
    },
  ],
});
const schema: DiscoveredSchema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "orders",
      comment: "",
      supported: true,
      engine: "MergeTree",
      columns: [{ name: "amount", type: "Int64", comment: "", supported: true }],
    },
  ],
  analysis: {
    findings: [
      {
        id: "grain:orders",
        table: "orders",
        kind: "grain",
        finding: "Candidate key duplicates.",
        evidence: "sample",
        proposedDefault: "Review grain",
        effect: "Totals can change.",
      },
    ],
    queries: 1,
    elapsedMs: 1,
    checkedTables: ["orders"],
    skippedTables: [],
  },
};
function decisions() {
  const issue = onboardingIssues(schema, contract)[0]!;
  return applyIssueAnswers({
    schema,
    contract,
    answers: [{ issueId: issue.id, fingerprint: issue.fingerprint, answer: "approve" }],
    userId: "owner",
    now: "2026-10-23T00:00:00Z",
  }).resolutions.map((value) => ({
    ...value,
    schemaFingerprint: schemaFingerprint(schema, value.table),
  }));
}
describe("durable onboarding evidence", () => {
  it("needs grain proof for a versioned table only while a dataset reads its raw rows", () => {
    const versioned = {
      ...schema,
      analysis: {
        ...schema.analysis!,
        findings: [
          {
            id: "versioned:orders",
            table: "orders",
            kind: "versioned" as const,
            finding: "orders can keep more than one row per record.",
            evidence: "metadata" as const,
            proposedDefault: "Read current rows",
            effect: "Totals can count old versions.",
          },
        ],
      },
    };
    const required = (rowResolution?: unknown) =>
      draftLedgerEntries(
        versioned,
        {
          ...contract,
          datasets: [{ ...contract.datasets[0]!, ...(rowResolution ? { rowResolution } : {}) }],
        } as typeof contract,
        [],
      ).find((entry) => entry.logicalKey === "finding:versioned:orders")?.requiredChecks;
    expect(required()).toEqual(["G3"]);
    expect(required({ kind: "final", engine: "replacing" })).toBeUndefined();
  });
  it("does not invent SQL proof or high confidence from discovery and approval", () => {
    const entries = draftLedgerEntries(schema, contract, decisions());
    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => entry.proof === null && entry.confidence !== "high")).toBe(
      true,
    );
    expect(ledgerContext(entries, contract)[0]?.confidence).toBe("low");
    expect(ledgerContext([], contract)[0]?.caveats).toContain(
      "Independent measure verification is incomplete; treat this answer as provisional.",
    );
  });
  it("counts an Owner's or Admin's confirmation as verification, but not a Developer's (0014, 2026-11-20)", () => {
    const confirmation = (admin: boolean, status: OnboardingEntry["status"] = "active") =>
      ({
        id: `c-${admin}-${status}`,
        logicalKey: "confirmation:orders.revenue",
        kind: "decision",
        claim: "Confirmed.",
        evidence: "Explicit confirmation.",
        proof: null,
        confidence: admin ? "high" : "medium",
        impact: "",
        appliesTo: { tables: [], measures: ["orders.revenue"] },
        status,
        fingerprint: "f",
        recordedAt: "2026-11-20T00:00:00Z",
        ...(admin ? { adminConfirmation: { checks: ["M2"] } } : {}),
      }) satisfies OnboardingEntry;
    const vouched = ledgerContext([confirmation(true)], contract)[0]!;
    expect(vouched.confidence).toBe("high");
    expect(vouched.caveats).toEqual([]);
    // A Developer's confirmation, or an admin's that went stale, stays provisional.
    for (const entry of [confirmation(false), confirmation(true, "stale")]) {
      expect(JSON.stringify(ledgerContext([entry], contract)[0]!.caveats)).toContain("provisional");
    }
  });

  it("invalidates decisions when a source column type changes", () => {
    const changed = {
      ...schema,
      tables: [
        { ...schema.tables[0]!, columns: [{ ...schema.tables[0]!.columns[0]!, type: "String" }] },
      ],
    };
    const entries = draftLedgerEntries(changed, contract, decisions());
    expect(entries.find((entry) => entry.kind === "decision")?.status).toBe("stale");
    expect(ledgerContext(entries, contract)[0]?.confidence).toBe("low");
  });
  it("deduplicates facts across retries without mixing evidence timestamps into identity", () => {
    expect(draftLedgerEntries(schema, contract, [], "2026-01-01")[0]?.id).toBe(
      draftLedgerEntries(schema, contract, [], "2026-02-01")[0]?.id,
    );
  });
  it("keeps SQL, proof values and raw fingerprints out of provider context", () => {
    const entry: OnboardingEntry = {
      ...draftLedgerEntries(schema, contract, [])[0]!,
      fingerprint: "private-fingerprint",
      proof: { sql: "secret SQL", result: { email: "private@example.com" }, at: "now" },
    };
    const serialized = JSON.stringify(ledgerContext([entry], contract));
    expect(serialized).not.toContain("secret");
    expect(serialized).not.toContain("private");
    expect(serialized).toContain("Candidate key duplicates");
  });
  it("skipped checks and checks for another measure cannot raise confidence", () => {
    const base = draftLedgerEntries(schema, contract, [])[0]!;
    const entries: OnboardingEntry[] = ["M1", "M2"].map((id) => ({
      ...base,
      id,
      appliesTo: { tables: [], measures: ["orders.other"] },
      check: { id, outcome: "passed" },
      proof: { sql: "SELECT 1", result: 1, at: "now" },
    }));
    expect(ledgerContext(entries, contract)[0]?.confidence).toBe("medium");
    expect(
      ledgerContext(
        entries.map((entry) => ({
          ...entry,
          appliesTo: { tables: [], measures: ["orders.revenue"] },
          check: { id: entry.id, outcome: "skipped" },
        })),
        contract,
      )[0]?.confidence,
    ).toBe("medium");
  });
});

function proofCell(id: string, measure = "orders.revenue", relationship?: string): OnboardingEntry {
  return {
    id: `${id}:${relationship ?? ""}`,
    logicalKey: `measure:${measure}:${id}`,
    kind: "fact",
    claim: "Routes agree.",
    evidence: "Server check.",
    confidence: "high",
    proof: { sql: "private query", result: { private: 123 }, at: "2026-10-24T00:00:00Z" },
    impact: "See measured impact.",
    appliesTo: { tables: ["orders"], measures: [measure] },
    status: "active",
    fingerprint: "fingerprint",
    recordedAt: "2026-10-24T00:00:00Z",
    check: { id, outcome: "passed", ...(relationship ? { relationship } : {}) },
  };
}
describe("measure proof scope and completeness", () => {
  it("does not use one measure's proof for another measure on the same source", () => {
    const two = {
      ...contract,
      datasets: [
        {
          ...contract.datasets[0]!,
          measures: [
            ...contract.datasets[0]!.measures,
            { ...contract.datasets[0]!.measures[0]!, name: "other" },
          ],
        },
      ],
    } as unknown as typeof contract;
    expect(
      ledgerContext([proofCell("M1"), proofCell("M2")], two).map((item) => item.confidence),
    ).toEqual(["high", "medium"]);
  });
  it("requires every applicable relationship cell and gives skipped/failed evidence precedence", () => {
    const joined = {
      ...contract,
      datasets: [
        {
          ...contract.datasets[0]!,
          relationships: [
            { name: "a", queryable: true },
            { name: "b", queryable: true },
          ],
        },
      ],
    } as unknown as typeof contract;
    const entries = [proofCell("M1"), proofCell("M2"), proofCell("J1", "orders.revenue", "a")];
    expect(ledgerContext(entries, joined)[0]?.confidence).toBe("medium");
    const b = proofCell("J1", "orders.revenue", "b");
    expect(ledgerContext([...entries, b], joined)[0]?.confidence).toBe("high");
    expect(
      ledgerContext(
        [
          ...entries,
          b,
          { ...b, id: "old-b", check: { ...b.check!, outcome: "skipped" }, confidence: "medium" },
        ],
        joined,
      )[0]?.confidence,
    ).toBe("medium");
    expect(
      ledgerContext(
        [...entries, b, { ...b, id: "old-b", check: { ...b.check!, outcome: "failed" } }],
        joined,
      )[0]?.confidence,
    ).toBe("low");
  });
  it("does not promote bounded grain evidence or endpoint-tenant models to high", () => {
    const grain = { ...proofCell("G3"), confidence: "medium" as const, requiredChecks: ["G3"] };
    expect(ledgerContext([proofCell("M1"), proofCell("M2"), grain], contract)[0]?.confidence).toBe(
      "medium",
    );
    const tenant = {
      ...contract,
      datasets: [{ ...contract.datasets[0]!, endpoint: { tenant: { kind: "required" } } }],
    } as unknown as typeof contract;
    expect(ledgerContext([proofCell("M1"), proofCell("M2")], tenant)[0]?.confidence).toBe("medium");
  });
});

describe("sampled verification", () => {
  it("keeps a pass on a sample at medium confidence with a caveat", () => {
    const fingerprint = measureCheckFingerprint(contract, schema);
    const passed = (scoped: boolean): MeasureCheck[] =>
      (["M1", "M2"] as const).map((check) => ({
        check,
        dataset: "orders",
        measure: "revenue",
        applicable: true,
        outcome: "passed",
        reason: "Agree.",
        fingerprint,
        ...(scoped ? { scope: { kind: "sample" as const, rows: 10_000 } } : {}),
        proof: { sql: "SELECT 1", result: {}, at: "2026-10-26T00:00:00Z" },
      }));
    const context = (scoped: boolean) =>
      ledgerContext(
        draftLedgerEntries(
          { ...schema, analysis: undefined, measureChecks: passed(scoped) },
          contract,
          [],
        ),
        contract,
      )[0]!;
    expect(context(false).confidence).toBe("high");
    const scoped = context(true);
    expect(scoped.confidence).toBe("medium");
    expect(JSON.stringify(scoped.caveats)).toContain("sample of the table");
  });
  it("records M6 repeated events as a fact with the repeated share", () => {
    const entries = draftLedgerEntries(
      {
        ...schema,
        grainChecks: [
          {
            id: "M6",
            table: "orders",
            applicable: true,
            status: "finding",
            checkedAt: "2026-10-30T00:00:00.000Z",
            scope: { kind: "bounded-rows", maxRows: 10000 },
            summary: "4 of 1000 sampled orders rows (0.4%) repeat an order_id already seen.",
            proof: {
              sql: "SELECT 1",
              result: {
                sampled_rows: 1000,
                unique_ids: 996,
                repeated_rows: 4,
                repeated_share_percent: 0.4,
              },
            },
          },
        ],
      },
      contract,
      [],
    );
    const fact = entries.find((entry) => entry.logicalKey === "grain:M6:orders");
    expect(fact).toMatchObject({
      kind: "fact",
      check: { id: "M6", outcome: "failed" },
      proof: { result: { repeated_share_percent: 0.4 } },
      impact: "Row counts of this table include repeated events; count distinct event ids instead.",
    });
  });
});
