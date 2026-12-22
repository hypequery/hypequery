import { describe, expect, it } from "vitest";
import {
  constraintFilter,
  embedConstraintsSchema,
  unenforceableConstraints,
  type EmbedConstraint,
} from "./constraints";

const dataset = {
  name: "shipments",
  filters: [
    { name: "account_id", field: "account_id", operators: ["eq", "in"] },
    { name: "region", field: "region", operators: ["eq"] },
  ],
} as never;

describe("embed constraints", () => {
  it("accepts eq with one value and in with a list", () => {
    expect(
      embedConstraintsSchema.safeParse([
        { filter: "account_id", operator: "in", value: [1, 2] },
        { filter: "region", operator: "eq", value: "EMEA" },
      ]).success,
    ).toBe(true);
  });

  it.each([
    [[{ filter: "region", operator: "eq", value: ["EMEA"] }]],
    [[{ filter: "region", operator: "in", value: [] }]],
    [[{ filter: "region", operator: "neq", value: "EMEA" }]],
    [[{ filter: "region; drop", operator: "eq", value: "EMEA" }]],
    [[{ filter: "region", operator: "eq", value: 1.5 }]],
    [[{ filter: "region", operator: "eq", value: { $hypequery: {} } }]],
    [
      [
        { filter: "region", operator: "eq", value: "EMEA" },
        { filter: "region", operator: "eq", value: "APAC" },
      ],
    ],
  ])("rejects constraints that can't be enforced safely: %j", (constraints) => {
    expect(embedConstraintsSchema.safeParse(constraints).success).toBe(false);
  });

  it("names constraints a dataset declares no matching filter or operator for", () => {
    const constraints: EmbedConstraint[] = [
      { filter: "account_id", operator: "in", value: [1] },
      { filter: "region", operator: "in", value: ["EMEA"] },
      { filter: "carrier", operator: "eq", value: "DHL" },
    ];
    expect(unenforceableConstraints(dataset, constraints).map((c) => c.filter)).toEqual([
      "region",
      "carrier",
    ]);
  });

  it("becomes a plain comparison against the declared filter", () => {
    expect(constraintFilter({ filter: "account_id", operator: "eq", value: 42 })).toEqual({
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "account_id" },
      right: { kind: "literal", value: 42 },
    });
    expect(constraintFilter({ filter: "account_id", operator: "in", value: ["a", "b"] })).toEqual({
      kind: "comparison",
      operator: "in",
      left: { kind: "reference", name: "account_id" },
      right: {
        kind: "literal",
        value: { $hypequery: { type: "array", version: 1, values: ["a", "b"] } },
      },
    });
  });
});
