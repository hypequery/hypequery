import { describe, expect, it } from "vitest";
import { tileFilterSchema } from "./document";
import { arrayLiteral, comparisonFilter } from "./filters";

describe("comparison filters", () => {
  it("carry a scalar as it is and a list as the protocol's array literal", () => {
    expect(comparisonFilter("region", "eq", "EMEA")).toEqual({
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "region" },
      right: { kind: "literal", value: "EMEA" },
    });
    const listed = comparisonFilter("plan", "in", ["pro", "team"]);
    expect(listed).toMatchObject({
      right: { value: { $hypequery: { type: "array", version: 1, values: ["pro", "team"] } } },
    });
    expect(tileFilterSchema.safeParse(listed).success).toBe(true);
  });

  it("copy the values they are given", () => {
    const values = [1, 2];
    const literal = arrayLiteral(values);
    values.push(3);
    expect(literal.$hypequery.values).toEqual([1, 2]);
  });
});
