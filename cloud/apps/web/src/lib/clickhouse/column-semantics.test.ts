import { describe, expect, it, vi } from "vitest";
import {
  columnRoleHints,
  runColumnSemantics,
  mergeColumnSemantics,
  COLUMN_SEMANTICS_LIMITS,
} from "@hypequery/onboard-engine/column-semantics";
import {
  semanticsContract as contract,
  semanticsSchema as schema,
  semanticGroups,
} from "@hypequery/onboard-engine/testing/column-semantics-fixture";
import { columnSemanticsIssues } from "@/lib/semantic-draft/checks/column-semantics-issues";
import { staticGates } from "@/lib/semantic-draft/checks/gates";
import { applyTool } from "@/lib/semantic-draft/tools/tools";
import { columnSemanticsEntries } from "@/lib/semantic-draft/ledger/column-semantics-ledger";
import { schemaForAssistant } from "@hypequery/onboard-engine/sample-policy";
import { ledgerContext, type OnboardingEntry } from "@/lib/semantic-draft/ledger/ledger";
const bindings = [{ dataset: "sales", measure: "revenue", column: "currency" }];
describe("column semantics", () => {
  it("keeps role scores as explicit hints, including ambiguous snapshot meanings", () => {
    const roles = columnRoleHints(
      {
        ...schema.tables[0]!,
        engineMetadata: { family: "ReplacingMergeTree", versionColumn: "version" },
        columns: [
          { name: "version", type: "UInt64", comment: "", supported: true },
          { name: "balance", type: "Decimal(20,2)", comment: "", supported: true },
        ],
      },
      contract,
    );
    expect(roles.every((role) => role.kind === "metadata-hint")).toBe(true);
    expect(roles[0]?.candidates[0]).toMatchObject({ role: "version", score: 1 });
    expect(roles[1]?.ambiguous).toBe(true);
  });
  it("retains exact sampled values/counts and spelling proposals without inventing synonyms or status meanings", async () => {
    const report = await runColumnSemantics(
      schema,
      contract,
      ["sales"],
      async () => semanticGroups(),
      () => 0,
    );
    const dictionary = report.observations.find(
      (observation) => observation.column === "status" && observation.check === "dictionary",
    )!;
    expect(dictionary.groups[0]).toMatchObject({
      value: "paid",
      rows: 2,
      aggregate: "30",
      rowSharePercent: 200 / 3,
    });
    expect(dictionary.variants).toEqual([["paid", "PAID "]]);
    expect(report.observations.find((observation) => observation.check === "M4")?.status).toBe(
      "observed",
    );
    expect(columnSemanticsIssues(contract, { ...schema, columnSemantics: report })).toEqual([]);
    expect(JSON.stringify(report)).not.toContain("synonyms");
  });
  it("does not mistake a sibling currency field for the measure's unit without an explicit reviewer binding", async () => {
    const unbound = await runColumnSemantics(schema, contract, ["sales"], async () =>
      semanticGroups(),
    );
    expect(unbound.observations.find((observation) => observation.check === "M3")?.status).toBe(
      "observed",
    );
    const bound = await runColumnSemantics(
      schema,
      contract,
      ["sales"],
      async () => semanticGroups(),
      () => 0,
      bindings,
    );
    expect(bound.observations.find((observation) => observation.check === "M3")?.status).toBe(
      "finding",
    );
    expect(columnSemanticsIssues(contract, { ...schema, columnSemantics: bound })).toHaveLength(1);
  });
  it("holds a mixed-unit measure at publication while chat edits can still fix it", async () => {
    const bound = await runColumnSemantics(
      schema,
      contract,
      ["sales"],
      async () => semanticGroups(),
      () => 0,
      bindings,
    );
    const reviewed = { ...schema, columnSemantics: bound };
    expect(staticGates(contract, reviewed, [])[1]?.ok).toBe(false);
    // Any edit changes the fingerprint; it must not read as a newly introduced issue.
    const edit = applyTool(
      "update_copy",
      { dataset: "sales", target: "measure", name: "revenue", description: "Revenue in EUR." },
      contract,
      reviewed,
    );
    expect(edit.isError).toBe(false);
    expect(staticGates(edit.contract, reviewed, [])[1]?.issues).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining("new column semantics check") }),
    );
  });
  it("does not call mixed null-only groups a unit counterexample", async () => {
    const report = await runColumnSemantics(
      schema,
      contract,
      ["sales"],
      async () =>
        JSON.stringify({
          sampled_rows: "3",
          sampled_distinct: "2",
          groups: [
            ["USD", "2", "0", "0"],
            ["EUR", "1", "0", "0"],
          ],
        }),
      () => 0,
      bindings,
    );
    expect(report.observations.find((cell) => cell.check === "M3")?.status).not.toBe("finding");
    expect(columnSemanticsIssues(contract, { ...schema, columnSemantics: report })).toEqual([]);
  });
  it("never probes sensitive columns or persists sensitive dictionary values and proof", async () => {
    const query = vi.fn<(sql: string) => Promise<string>>(async () =>
      semanticGroups([["alice@example.com", "3", "30"]]),
    );
    const report = await runColumnSemantics(schema, contract, ["sales"], query);
    expect(query.mock.calls.every(([sql]) => !sql.includes("customer_email"))).toBe(true);
    expect(JSON.stringify(report)).not.toContain("alice@example.com");
    expect(
      report.observations.every(
        (observation) =>
          observation.status === "skipped" &&
          observation.proof === null &&
          observation.groups.length === 0,
      ),
    ).toBe(true);
  });
  it("labels empty data, unavailable partitions, query errors and exhausted budgets as unverified", async () => {
    for (const body of [
      JSON.stringify({ sampled_rows: "0", sampled_distinct: "0", groups: [] }),
      "not-json",
    ]) {
      const report = await runColumnSemantics(schema, contract, ["sales"], async () => body);
      expect(report.observations.every((observation) => observation.status === "skipped")).toBe(
        true,
      );
    }
    const columns = Array.from({ length: 120 }, (_, i) => ({
      name: `status_${i}`,
      type: "LowCardinality(String)",
      comment: "",
      supported: true,
    }));
    const query = vi.fn(async () => semanticGroups());
    const report = await runColumnSemantics(
      { ...schema, tables: [{ ...schema.tables[0]!, columns }] },
      contract,
      ["sales"],
      query,
      () => 0,
    );
    expect(query).toHaveBeenCalledTimes(COLUMN_SEMANTICS_LIMITS.queries);
    expect(report.observations).toHaveLength(COLUMN_SEMANTICS_LIMITS.observations);
    expect(report.unprofiledChecks).toBeGreaterThan(0);
  });
  it("strips all dictionary values/proof at every provider mode and keeps observations below high confidence", async () => {
    const report = await runColumnSemantics(
      schema,
      contract,
      ["sales"],
      async () => semanticGroups(),
      () => 0,
      [],
    );
    const enriched = { ...schema, columnSemantics: report };
    for (const mode of ["all", "detected", "none"] as const) {
      const serialized = JSON.stringify(schemaForAssistant(enriched, { mode, overrides: [] }));
      expect(serialized).not.toContain("PAID ");
      expect(serialized).not.toContain("groupArray");
      expect(serialized).not.toContain("rowSharePercent");
      expect(serialized).toContain("metadata-hint");
    }
    const entries = columnSemanticsEntries(enriched, contract);
    expect(entries.some((entry) => entry.confidence === "high")).toBe(false);
    const verified: OnboardingEntry[] = ["M1", "M2"].map((id) => ({
      ...entries[0]!,
      id,
      logicalKey: id,
      kind: "fact",
      appliesTo: { tables: [], measures: ["sales.revenue"] },
      confidence: "high",
      confidenceCeiling: undefined,
      check: { id, outcome: "passed" },
      proof: { sql: "SELECT proof", result: 3, at: "now" },
    }));
    expect(ledgerContext([...verified, ...entries], contract)[0]?.confidence).toBe("medium");
    expect(JSON.stringify(ledgerContext(entries, contract))).not.toContain("PAID ");
  });
  it("preserves old table findings and their original fingerprint when a smaller run checks another table", async () => {
    const previous = await runColumnSemantics(
      schema,
      contract,
      ["sales"],
      async () => semanticGroups(),
      () => 0,
      bindings,
    );
    const next = await runColumnSemantics(
      { ...schema, tables: [{ ...schema.tables[0]!, name: "other" }] },
      contract,
      ["other"],
      async () => semanticGroups(),
      () => 1,
      [],
    );
    const combined = mergeColumnSemantics(previous, next, contract);
    expect(combined.observations.filter((observation) => observation.table === "sales")).toEqual(
      previous.observations,
    );
    expect(combined.unitBindings).toEqual(bindings);
    expect(columnSemanticsIssues(contract, { ...schema, columnSemantics: combined })).toHaveLength(
      1,
    );
  });
});
