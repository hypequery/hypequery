import { validateProtocolDeploymentContract, parseProtocolIdentifier } from "@hypequery/protocol";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { gateProtocol, staticGates } from "@/lib/semantic-draft/checks/gates";
import { heldMeasureIssues } from "@/lib/semantic-draft/checks/held-measure-issues";
import {
  onboardingDecisionContext,
  applyIssueAnswers,
  issueAnswerSchema,
  onboardingIssues,
  type OnboardingAnswer,
  type OnboardingResolution,
} from "./issues";
const dataset = {
  name: "orders",
  source: "orders",
  tenant: { kind: "not-required" },
  dimensions: [],
  measures: [
    { name: "revenue", aggregation: "sum", field: "amount", filters: [] },
    {
      kind: "derived",
      name: "doubleRevenue",
      uses: [{ alias: "total", measure: "revenue" }],
      expression: {
        kind: "binary",
        operator: "add",
        left: { kind: "reference", name: "total" },
        right: { kind: "reference", name: "total" },
      },
    },
  ],
  filters: [],
  relationships: [],
} as const;
const contract = validateProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [dataset],
});
const finding = {
  id: "versioned:orders",
  table: "orders",
  kind: "versioned",
  finding: "Rows can contain earlier record versions.",
  evidence: "metadata",
  proposedDefault: "Hold raw totals until resolved sources are available.",
  effect: "Old versions inflate totals.",
} as const;
const schema = {
  database: "analytics",
  truncated: false,
  tables: [],
  analysis: { findings: [finding], queries: 0, elapsedMs: 0, checkedTables: [], skippedTables: [] },
} as DiscoveredSchema;
const issue = onboardingIssues(schema, contract)[0]!;
const answer = (value: Partial<OnboardingAnswer> = {}): OnboardingAnswer => ({
  issueId: issue.id,
  fingerprint: issue.fingerprint,
  answer: "approve",
  ...value,
});
const apply = (value: Partial<OnboardingAnswer> = {}) =>
  applyIssueAnswers({
    schema,
    contract,
    answers: [answer(value)],
    userId: "member",
    now: "2026-10-23T00:00:00Z",
  });
describe("onboarding decisions", () => {
  it("keeps raw sample fingerprints out of model decision context", () => {
    const resolution = {
      ...apply().resolutions[0]!,
      fingerprint: "private@example.com",
      userId: "private-user",
    };
    expect(JSON.stringify(onboardingDecisionContext([resolution]))).not.toContain("private");
    expect(onboardingDecisionContext([resolution])).toHaveLength(1);
  });
  it("holds measures at publication without blocking edits that fix them", () => {
    const discovered = {
      ...schema,
      tables: [
        {
          name: "orders",
          comment: "",
          supported: true,
          engine: "MergeTree",
          columns: [{ name: "amount", type: "Decimal(18, 2)", comment: "", supported: true }],
        },
      ],
    } as DiscoveredSchema;
    const publication = staticGates(contract, discovered, [])[1]!;
    expect(publication.ok).toBe(false);
    expect(publication.issues.map((issue) => issue.message).join(" ")).toContain(
      "isn't included yet",
    );
    // The table editor and proposal approval check edits without resolutions.
    expect(staticGates(contract, discovered)[1]).toMatchObject({ ok: true, issues: [] });
  });
  it("stops holding versioned totals once the dataset reads current rows", () => {
    const resolved = validateProtocolDeploymentContract({
      kind: "hypequery-deployment",
      version: 2,
      datasets: [{ ...dataset, rowResolution: { kind: "final", engine: "replacing" } }],
    });
    expect(heldMeasureIssues(resolved, [], schema)).toEqual([]);
  });
  it("holds unanswered and changed findings until an explicit current decision exists", () => {
    expect(heldMeasureIssues(contract, [], schema)).toHaveLength(2);
    const previous = apply({ answer: "reject" });
    const changed = {
      ...schema,
      analysis: { ...schema.analysis!, findings: [{ ...finding, finding: "New evidence" }] },
    };
    expect(heldMeasureIssues(contract, previous.resolutions, changed)).toHaveLength(2);
  });
  it("records approve as a decision, defer as an assumption, reject as a rejection", () => {
    expect(apply().resolutions[0]).toMatchObject({
      kind: "decision",
      hold: true,
      claim: finding.proposedDefault,
      userId: "member",
    });
    expect(apply({ answer: "later" }).resolutions[0]).toMatchObject({
      kind: "assumption",
      hold: true,
    });
    expect(apply({ answer: "reject" }).resolutions[0]).toMatchObject({
      kind: "rejected",
      hold: true,
    });
    expect(
      apply({ answer: "reject", alternative: "custom", text: "Use settled invoices" })
        .resolutions[0],
    ).toMatchObject({ kind: "decision", alternative: "Use settled invoices", hold: true });
  });
  it("holds every affected base and derived measure, including measures added after rejection", () => {
    expect(gateProtocol(contract)).toEqual({ gate: "protocol", ok: true, issues: [] });
    const result = apply({ answer: "reject" });
    expect(heldMeasureIssues(contract, result.resolutions)).toHaveLength(dataset.measures.length);
    const changed = {
      ...contract,
      datasets: [
        {
          ...contract.datasets[0]!,
          measures: [
            ...contract.datasets[0]!.measures,
            { ...contract.datasets[0]!.measures[0]!, name: parseProtocolIdentifier("newRevenue") },
          ],
        },
      ],
    };
    expect(heldMeasureIssues(changed, result.resolutions)).toHaveLength(
      dataset.measures.length + 1,
    );
    const gate = staticGates(contract, schema, result.resolutions).find(
      (gate) => gate.gate === "schema",
    )!;
    expect(gate.ok).toBe(false);
    expect(gate.issues.some((issue) => issue.message.includes("isn't included yet"))).toBe(true);
  });
  it("holds only row totals for versioned findings, and nothing for status findings", () => {
    const mixed = validateProtocolDeploymentContract({
      kind: "hypequery-deployment",
      version: 2,
      datasets: [
        {
          ...dataset,
          measures: [
            ...dataset.measures,
            { name: "customers", aggregation: "countDistinct", field: "amount", filters: [] },
            { name: "largest", aggregation: "max", field: "amount", filters: [] },
          ],
        },
      ],
    });
    const held = (issues: { path: string }[]) => issues.map((issue) => issue.path);
    // revenue (sum) and doubleRevenue (derived from it) stay held; the others can publish.
    expect(held(heldMeasureIssues(mixed, [], schema))).toEqual([
      "$.datasets[0].measures[0]",
      "$.datasets[0].measures[1]",
    ]);
    expect(held(heldMeasureIssues(mixed, apply().resolutions))).toHaveLength(2);
    const statuses = {
      ...schema,
      analysis: {
        ...schema.analysis!,
        findings: [{ ...finding, id: "statuses:orders:status", kind: "statuses" as const }],
      },
    };
    // Status is a dimension: totals count every status and nothing waits on a status choice.
    expect(heldMeasureIssues(mixed, [], statuses)).toEqual([]);
    expect(onboardingIssues(statuses, mixed)).toEqual([]);
  });
  it("removes measures and their derived dependents deterministically without changing the input", () => {
    const result = apply({ answer: "reject", alternative: "remove" });
    expect(result.contract.datasets[0]!.measures).toEqual([]);
    expect(contract.datasets[0]!.measures.length).toBeGreaterThan(0);
    expect(heldMeasureIssues(result.contract, result.resolutions)).toEqual([]);
    expect(() => validateProtocolDeploymentContract(result.contract)).not.toThrow();
  });
  it("rejects stale findings and duplicate answers atomically", () => {
    expect(() => apply({ fingerprint: "old" })).toThrow(/findings changed/);
    expect(() =>
      applyIssueAnswers({ schema, contract, answers: [answer(), answer()], userId: "member" }),
    ).toThrow(/findings changed/);
  });
  it("keeps durable history and reopens a finding when evidence changes", () => {
    const old = apply().resolutions;
    const result = applyIssueAnswers({
      schema,
      contract,
      resolutions: old,
      answers: [answer({ answer: "later" })],
      userId: "another",
    });
    expect(result.resolutions).toHaveLength(2);
    expect(onboardingIssues(schema, contract, result.resolutions)[0]!.resolution?.kind).toBe(
      "assumption",
    );
    const changed = {
      ...schema,
      analysis: { ...schema.analysis!, findings: [{ ...finding, finding: "Evidence changed" }] },
    };
    expect(onboardingIssues(changed, contract, result.resolutions)[0]!.resolution).toBeUndefined();
  });
  it("requires explicit rejection alternatives and bounded custom text", () => {
    expect(issueAnswerSchema.safeParse(answer({ alternative: "remove" })).success).toBe(false);
    expect(
      issueAnswerSchema.safeParse(answer({ answer: "reject", alternative: "custom", text: "" }))
        .success,
    ).toBe(false);
    expect(
      issueAnswerSchema.safeParse(
        answer({ answer: "reject", alternative: "custom", text: "x".repeat(2001) }),
      ).success,
    ).toBe(false);
  });
});

describe("aggregate-state holds", () => {
  it("lets a sum over a SimpleAggregateFunction(sum) column through and holds the rest", () => {
    const schema = {
      database: "analytics",
      truncated: false,
      tables: [
        {
          name: "daily_active_users",
          supported: true,
          columns: [
            { name: "events", type: "SimpleAggregateFunction(sum, UInt64)", supported: true },
            { name: "users", type: "AggregateFunction(uniq, UUID)", supported: false },
          ],
        },
      ],
      analysis: {
        findings: [
          {
            id: "aggregate-state:daily_active_users",
            table: "daily_active_users",
            kind: "aggregate-state",
            evidence: "metadata",
            finding: "Stored aggregate results.",
            proposedDefault: "Leave out",
            effect: "Counting rows does not count events.",
          },
        ],
        queries: 0,
        elapsedMs: 0,
        checkedTables: [],
        skippedTables: [],
      },
    } as unknown as DiscoveredSchema;
    const contract = {
      datasets: [
        {
          name: "dau",
          source: "daily_active_users",
          dimensions: [],
          filters: [],
          measures: [
            { name: "total_events", aggregation: "sum", field: "events", filters: [] },
            { name: "rows", aggregation: "count", filters: [] },
            {
              name: "active_users",
              aggregation: "merge",
              stateFunction: "uniq",
              field: "users",
              filters: [],
            },
          ],
        },
      ],
    } as unknown as ProtocolDeploymentContract;
    const held = heldMeasureIssues(contract, [], schema);
    // The merge measure reads the states it was made for; counting state rows is held.
    expect(held.map((issue) => issue.path)).toEqual(["$.datasets[0].measures[1]"]);
    expect(held[0]!.message).toMatch(/make it a merge measure over the state column/);
  });
});

describe("status rules", () => {
  const measure = (name: string, filters: unknown[]) => ({
    name,
    aggregation: "sum",
    field: "amount",
    filters,
  });
  const status = (operator: "eq" | "in", value: unknown) => ({
    kind: "comparison",
    operator,
    left: { kind: "reference", name: "status" },
    right: { kind: "literal", value },
  });
  const contract = {
    datasets: [
      {
        name: "invoices",
        source: "invoices",
        dimensions: [
          {
            name: "status",
            type: "string",
            filterable: true,
            source: { kind: "column", column: "status" },
          },
        ],
        filters: [{ name: "status", field: "status", operators: ["eq", "in"] }],
        measures: [
          measure("paid_amount", [status("eq", "paid")]),
          measure("billed", [
            status("in", { $hypequery: { type: "array", version: 1, values: ["paid", "open"] } }),
          ]),
          measure("draft_amount", [status("eq", "draft")]),
          measure("everything", []),
        ],
      },
    ],
  } as unknown as ProtocolDeploymentContract;
  const rule = {
    issueId: "statuses:invoices:status",
    fingerprint: "fp",
    table: "invoices",
    kind: "decision",
    answer: "reject",
    claim: "Include only paid, open, uncollectible",
    hold: false,
    userId: "u",
    recordedAt: "2026-10-26",
  } satisfies OnboardingResolution;
  it("never holds a measure for an earlier status rule, nor offers it to the assistant", () => {
    expect(heldMeasureIssues(contract, [rule])).toEqual([]);
    expect(onboardingDecisionContext([rule])).toEqual([]);
  });
});
