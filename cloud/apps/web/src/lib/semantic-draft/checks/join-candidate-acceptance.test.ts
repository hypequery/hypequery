import { describe, expect, it } from "vitest";
import { validateProtocolDeploymentContract } from "@hypequery/protocol";
import {
  proposedJoinContract,
  requireJoinFanOutProof,
  withJoinCandidateReport,
} from "./join-candidate-acceptance";
import {
  joinCandidateFingerprint,
  type JoinCandidate,
} from "@hypequery/onboard-engine/join-candidates";
import {
  measureCheckFingerprint,
  type MeasureCheck,
} from "@hypequery/onboard-engine/measure-checks";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
const schema: DiscoveredSchema = {
  database: "db",
  truncated: false,
  tables: ["orders", "customers"].map((name) => ({
    name,
    supported: true,
    comment: "",
    engine: "MergeTree",
    columns: ["id", "customer_id"].map((name) => ({
      name,
      supported: true,
      type: "UInt64",
      comment: "",
    })),
  })),
};
const contract = validateProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: ["orders", "customers"].map((name) => ({
    name,
    source: name,
    tenant: { kind: "not-required" },
    dimensions: [],
    measures: [{ name: "total", aggregation: "count", field: "id", filters: [] }],
    filters: [],
    relationships: [],
  })),
});
const candidate: JoinCandidate = {
  id: "a".repeat(64),
  child: { table: "orders", column: "customer_id" },
  parent: { table: "customers", column: "id" },
  sources: ["name"],
  entityNameMatch: true,
  fingerprint: joinCandidateFingerprint(schema),
  outcome: "proposed",
  reason: "Measured sampled containment",
  proof: { sql: "SELECT bounded", result: { matched_keys: 40 }, at: "2026-10-24T00:00:00Z" },
};
describe("explicit join acceptance", () => {
  it("uses the physical key behind aliases and refuses to substitute a shadowing dimension", () => {
    const shadowed = validateProtocolDeploymentContract({
      ...contract,
      datasets: contract.datasets.map((dataset) =>
        dataset.name === "orders"
          ? {
              ...dataset,
              dimensions: [
                {
                  name: "customer_id",
                  type: "number",
                  filterable: false,
                  groupable: false,
                  source: { kind: "column", column: "id" },
                },
                {
                  name: "actual_customer",
                  type: "number",
                  filterable: false,
                  groupable: false,
                  source: { kind: "column", column: "customer_id" },
                },
              ],
            }
          : dataset,
      ),
    });
    expect(
      proposedJoinContract(shadowed, schema, candidate).contract.datasets[0]?.relationships[0]
        ?.from,
    ).toBe("actual_customer");
    const ambiguous = validateProtocolDeploymentContract({
      ...shadowed,
      datasets: shadowed.datasets.map((dataset) =>
        dataset.name === "orders"
          ? { ...dataset, dimensions: dataset.dimensions.slice(0, 1) }
          : dataset,
      ),
    });
    expect(() => proposedJoinContract(ambiguous, schema, candidate)).toThrow(/shadows/);
  });
  it("invalidates previous J1 proof when a fresh observation contradicts an accepted relationship", () => {
    const proof = {
      check: "J1" as const,
      dataset: "orders",
      measure: "total",
      relationship: "customers",
      applicable: true,
      outcome: "passed" as const,
      fingerprint: "prior",
      reason: "Prior full proof",
      proof: { sql: "SELECT 1", result: {}, at: "earlier" },
    };
    const report = {
      candidates: [
        {
          ...candidate,
          outcome: "rejected" as const,
          decision: {
            kind: "accepted" as const,
            userId: "user",
            at: "earlier",
            dataset: "orders",
            relationship: "customers",
          },
        },
      ],
      queries: 1,
      omitted: 0,
      at: "now",
      fingerprint: candidate.fingerprint,
    };
    const next = withJoinCandidateReport(
      { ...schema, measureChecks: [proof, { ...proof, dataset: "unrelated" }] },
      report,
    );
    expect(next.measureChecks).toEqual([{ ...proof, dataset: "unrelated" }]);
  });

  it("names a hierarchy within one dataset for its key, not for the dataset itself", () => {
    const self: JoinCandidate = {
      ...candidate,
      child: { table: "customers", column: "customer_id" },
      parent: { table: "customers", column: "id" },
    };
    const proposal = proposedJoinContract(contract, schema, self);
    expect(proposal.relationship).toBe("customer");
    expect(
      proposal.contract.datasets.find((dataset) => dataset.name === "customers")?.relationships,
    ).toEqual([
      expect.objectContaining({ name: "customer", target: "customers", from: "customer_id" }),
    ]);
  });
  it("only builds a temporary relationship and requires current J1 for every affected measure before it can be persisted", () => {
    const proposal = proposedJoinContract(contract, schema, candidate);
    expect(contract.datasets[0]?.relationships).toEqual([]);
    expect(proposal.contract.datasets[0]?.relationships[0]).toMatchObject({
      target: "customers",
      from: "customer_id",
      to: "id",
      queryable: true,
    });
    expect(() => requireJoinFanOutProof(proposal, schema, [])).toThrow(/every affected measure/i);
    const check: MeasureCheck = {
      check: "J1",
      dataset: "orders",
      measure: "total",
      relationship: proposal.relationship,
      applicable: true,
      outcome: "passed",
      reason: "Complete row/measure routes agree",
      fingerprint: measureCheckFingerprint(proposal.contract, schema),
      proof: {
        sql: "SELECT full_row_fan_out",
        result: { primary_rows: 80, secondary_rows: 80 },
        at: "2026-10-24T00:00:00Z",
      },
    };
    expect(() => requireJoinFanOutProof(proposal, schema, [check])).not.toThrow();
    for (const changed of [
      { ...check, outcome: "skipped" as const },
      { ...check, fingerprint: "stale" },
      { ...check, relationship: "other" },
      { ...check, proof: null },
    ])
      expect(() => requireJoinFanOutProof(proposal, schema, [changed])).toThrow();
  });
  it("refuses unsupported current-row semantics, rejected/unchecked candidates and stale metadata", () => {
    for (const changed of [
      { ...candidate, acceptanceBlocked: "Resolved-source support is unavailable" },
      { ...candidate, outcome: "rejected" as const },
      { ...candidate, proof: undefined },
      { ...candidate, fingerprint: "stale" },
      { ...candidate, decision: { kind: "rejected" as const, userId: "user", at: "now" } },
    ])
      expect(() => proposedJoinContract(contract, schema, changed)).toThrow();
  });
  it("does not guess which model dataset a source table means and does not replace an existing relationship", () => {
    const proposal = proposedJoinContract(contract, schema, candidate);
    expect(() => proposedJoinContract(proposal.contract, schema, candidate)).toThrow(
      /already exists/,
    );
    const ambiguous = validateProtocolDeploymentContract({
      ...contract,
      datasets: [...contract.datasets, { ...contract.datasets[0]!, name: "orders_copy" }],
    });
    expect(() => proposedJoinContract(ambiguous, schema, candidate)).toThrow(/unambiguous/);
  });
});
