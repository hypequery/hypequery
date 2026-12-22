import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import {
  byConfidence,
  copyRisks,
  modellingRisks,
  needsALook,
  scoreMeasure,
  sortedByConfidence,
  withInputs,
  type MeasureConfidence,
} from "./measure-confidence";

type Dataset = ProtocolDeploymentContract["datasets"][number];
type Measure = Dataset["measures"][number];

const ref = (name: string) => ({ kind: "reference", name }) as never;
const lit = (value: unknown) => ({ kind: "literal", value }) as never;
const compare = (operator: string, column: string, value: unknown) =>
  ({ kind: "comparison", operator, left: ref(column), right: lit(value) }) as never;
const base = (name: string, extra: object = {}) =>
  ({ name, aggregation: "count", field: "id", filters: [], ...extra }) as unknown as Measure;
const derived = (name: string, uses: string[]) =>
  ({
    kind: "derived",
    name,
    uses: uses.map((measure) => ({ alias: measure, measure })),
    expression: ref(uses[0]!),
  }) as unknown as Measure;
const dataset = (measures: Measure[], name = "customers") =>
  ({ name, source: name, measures }) as unknown as Dataset;
const score = (measure: Measure, input: Partial<Parameters<typeof scoreMeasure>[0]> = {}) =>
  scoreMeasure({ dataset: dataset([measure]), measure, checks: [], ...input });

describe("scoreMeasure", () => {
  it("is High with a full pass and nothing risky", () => {
    expect(score(base("customers"))).toEqual({ level: "high", reasons: [] });
  });

  it("needs review on a failed check or an open finding, ahead of milder reasons", () => {
    expect(
      score(base("customers"), { checks: [{ kind: "failed", reason: "Totals differ." }] }).level,
    ).toBe("needs-review");
    const result = score(derived("ratio", ["customers"]), {
      checks: [{ kind: "partial", reason: "Sampled." }],
      openFindings: ["MRR mixes 11 currencies"],
    });
    expect(result.level).toBe("needs-review");
    expect(result.reasons[0]).toBe("MRR mixes 11 currencies");
    expect(result.reasons).toContain("Sampled.");
    expect(score(base("x"), { checks: [{ kind: "blocked", reason: "Held." }] }).level).toBe(
      "needs-review",
    );
  });

  it("suggests review for no automatic check, a sample, or one modelling risk", () => {
    for (const kind of ["unchecked", "partial"] as const)
      expect(score(base("customers"), { checks: [{ kind, reason: kind }] })).toEqual({
        level: "review-suggested",
        reasons: [kind],
      });
    expect(score(base("customers"), { assumptions: ["Trials count as customers."] })).toEqual({
      level: "review-suggested",
      reasons: ["Rests on an assumption: Trials count as customers."],
    });
  });
});

describe("modellingRisks", () => {
  it("names a placeholder filter, estimated states and derived formulas", () => {
    expect(
      modellingRisks(base("churned", { filters: [compare("gte", "churned_at", "1971-01-01")] })),
    ).toEqual([
      "Filters on churned_at ≥ '1971-01-01', a placeholder value standing in for a plainer condition.",
    ]);
    expect(modellingRisks(base("x", { filters: [compare("neq", "plan_id", -1)] }))).toHaveLength(1);
    expect(modellingRisks(base("x", { filters: [compare("gte", "at", "2024-01-01")] }))).toEqual(
      [],
    );
    expect(modellingRisks(base("users", { aggregation: "merge", stateFunction: "uniq" }))).toEqual([
      "Estimates a distinct count, so totals can be slightly off.",
    ]);
    expect(modellingRisks(base("users", { aggregation: "merge", stateFunction: "sum" }))).toEqual(
      [],
    );
    expect(modellingRisks(derived("ratio", ["a"]))).toEqual([
      "Computed from other measures, so it is only as right as they are.",
    ]);
  });
});

describe("copyRisks", () => {
  it("flags a name that promises a condition the definition doesn't apply", () => {
    const churned = base("churned_customers", { label: "Churned customers", field: "tenant_id" });
    expect(copyRisks(dataset([churned]), churned)).toEqual([
      'Its name says "churned", but nothing in its definition picks out churned rows.',
    ]);
  });

  it("accepts a filter on a related column or value", () => {
    const churned = base("churned_customers", {
      filters: [compare("gte", "churned_at", "2020-01-01")],
    });
    const paid = base("paid_invoices", { filters: [compare("eq", "status", "paid")] });
    expect(copyRisks(dataset([churned]), churned)).toEqual([]);
    expect(copyRisks(dataset([paid], "invoices"), paid)).toEqual([]);
    expect(copyRisks(dataset([base("active_users")], "events"), base("active_users"))).toEqual([]);
  });
});

describe("ordering", () => {
  const item = (measure: string, level: MeasureConfidence["level"], reviewed = false) => ({
    dataset: "d",
    measure,
    level,
    reasons: [],
    reviewed,
  });

  it("puts the least certain first, keeping model order within a level", () => {
    const items = [
      item("a", "high"),
      item("b", "review-suggested"),
      item("c", "needs-review"),
      item("d", "review-suggested"),
    ];
    expect(byConfidence(items).map((entry) => entry.measure)).toEqual(["c", "b", "d", "a"]);
    expect(
      sortedByConfidence(
        [
          { dataset: "d", measure: "a" },
          { dataset: "d", measure: "c" },
          { dataset: "d", measure: "z" },
        ],
        items,
      ).map((entry) => entry.measure),
    ).toEqual(["c", "a", "z"]);
  });

  it("queues measures below High that no one has reviewed", () => {
    expect(
      needsALook([
        item("a", "high"),
        item("b", "review-suggested", true),
        item("c", "review-suggested"),
        item("d", "needs-review"),
      ]).map((entry) => entry.measure),
    ).toEqual(["d", "c"]);
  });

  it("marks a derived measure as needing review when an input does", () => {
    const contract = {
      datasets: [dataset([base("a"), derived("ratio", ["a"])], "d")],
    } as unknown as ProtocolDeploymentContract;
    const [, ratio] = withInputs(contract, [
      item("a", "needs-review"),
      item("ratio", "review-suggested"),
    ]);
    expect(ratio).toMatchObject({
      level: "needs-review",
      reasons: ["Uses a, which needs review."],
    });
  });
});
