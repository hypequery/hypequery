import { validateProtocolSemanticQuery } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import { protocolCalculations, protocolFilters } from "./flat-filters";

/** What the executor's envelope does with the result: it must accept it. */
function validated(filters: unknown) {
  return validateProtocolSemanticQuery({
    kind: "dataset",
    dataset: "orders",
    measures: ["revenue"],
    filters,
  }).filters;
}

describe("protocolFilters", () => {
  it("turns Core's flat client filters into comparisons the protocol accepts", () => {
    const filters = protocolFilters([
      { field: "status", operator: "eq", value: "paid" },
      { field: "amount", operator: "gte", value: 10 },
      { field: "country", operator: "in", value: ["DE", "FR"] },
      { field: "amount", operator: "between", value: [1, 5] },
      { field: "region", operator: "isNull" },
      { field: "region", operator: "isNotNull" },
    ]);
    expect(validated(filters)).toEqual([
      {
        kind: "comparison",
        operator: "eq",
        left: { kind: "reference", name: "status" },
        right: { kind: "literal", value: "paid" },
      },
      {
        kind: "comparison",
        operator: "gte",
        left: { kind: "reference", name: "amount" },
        right: { kind: "literal", value: 10 },
      },
      {
        kind: "comparison",
        operator: "in",
        left: { kind: "reference", name: "country" },
        right: {
          kind: "literal",
          value: { $hypequery: { type: "array", version: 1, values: ["DE", "FR"] } },
        },
      },
      {
        kind: "comparison",
        operator: "between",
        left: { kind: "reference", name: "amount" },
        right: {
          kind: "literal",
          value: { $hypequery: { type: "tuple", version: 1, values: [1, 5] } },
        },
      },
      { kind: "comparison", operator: "isNull", left: { kind: "reference", name: "region" } },
      { kind: "comparison", operator: "isNotNull", left: { kind: "reference", name: "region" } },
    ]);
  });

  it("leaves a predicate already in protocol form unchanged", () => {
    const predicate = {
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "status" },
      right: { kind: "literal", value: "paid" },
    };
    expect(protocolFilters([predicate])).toEqual([predicate]);
  });

  it("leaves anything that isn't exactly the flat shape for the envelope to refuse", () => {
    const odd = [
      { field: "status", operator: "eq" },
      { field: "region", operator: "isNull", value: null },
      { field: "status", operator: "eq", value: "paid", extra: true },
      { field: 1, operator: "eq", value: "paid" },
      "status = paid",
    ];
    expect(protocolFilters(odd)).toEqual(odd);
    for (const item of odd) expect(() => validated([item])).toThrow();
    expect(protocolFilters("status")).toBe("status");
  });

  it("turns Core's and/or/not filter groups (RFC 0029) into logical predicates, recursively", () => {
    const paid = { field: "status", operator: "eq", value: "paid" };
    const big = { field: "amount", operator: "gte", value: 10 };
    const eu = { field: "country", operator: "in", value: ["DE", "FR"] };
    const comparison = (name: string, operator: string, value: unknown) => ({
      kind: "comparison",
      operator,
      left: { kind: "reference", name },
      right: { kind: "literal", value },
    });
    const filters = protocolFilters([
      { or: [paid, { and: [big, { not: eu }] }] },
      // A one-item group is its item, as Core's adapter makes it.
      { and: [big] },
    ]);
    expect(validated(filters)).toEqual([
      {
        kind: "logical",
        operator: "or",
        operands: [
          comparison("status", "eq", "paid"),
          {
            kind: "logical",
            operator: "and",
            operands: [
              comparison("amount", "gte", 10),
              {
                kind: "logical",
                operator: "not",
                operand: comparison("country", "in", {
                  $hypequery: { type: "array", version: 1, values: ["DE", "FR"] },
                }),
              },
            ],
          },
        ],
      },
      comparison("amount", "gte", 10),
    ]);
    // A group that isn't exactly one of and/or/not is left for the envelope to refuse.
    const odd = { and: [paid], or: [big] };
    expect(protocolFilters([odd])).toEqual([odd]);
  });

  it("turns a filter calculation's flat where into comparisons", () => {
    const calculations = protocolCalculations([
      {
        name: "paidRevenue",
        filter: { measure: "revenue", where: [{ field: "status", operator: "eq", value: "paid" }] },
      },
      { name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } },
    ]);
    expect(calculations).toEqual([
      {
        name: "paidRevenue",
        filter: {
          measure: "revenue",
          where: [
            {
              kind: "comparison",
              operator: "eq",
              left: { kind: "reference", name: "status" },
              right: { kind: "literal", value: "paid" },
            },
          ],
        },
      },
      { name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } },
    ]);
  });
});
