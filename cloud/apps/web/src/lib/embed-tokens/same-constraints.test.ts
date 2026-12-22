import { describe, expect, it } from "vitest";

import type { EmbedConstraint } from "./constraint-schema";
import { sameConstraints } from "./same-constraints";

const region: EmbedConstraint = { filter: "region", operator: "eq", value: "eu" };
const plans: EmbedConstraint = { filter: "plan", operator: "in", value: ["pro", "team"] };

describe("sameConstraints", () => {
  it("ignores key order, as jsonb stores it, and the order of constraints and values", () => {
    const stored = [
      { value: ["team", "pro"], filter: "plan", operator: "in" },
      { value: "eu", filter: "region", operator: "eq" },
    ] as EmbedConstraint[];
    expect(sameConstraints([region, plans], stored)).toBe(true);
    expect(sameConstraints([], [])).toBe(true);
  });

  it.each<[string, EmbedConstraint[]]>([
    ["a dropped constraint", [region]],
    ["an added constraint", [region, plans, { filter: "team", operator: "eq", value: "a" }]],
    ["another value", [{ ...region, value: "us" }, plans]],
    ["another value type", [{ filter: "region", operator: "eq", value: true }, plans]],
    ["another filter", [{ ...region, filter: "country" }, plans]],
    ["a wider list", [region, { ...plans, value: ["pro", "team", "free"] } as EmbedConstraint]],
    ["another operator", [{ filter: "region", operator: "in", value: ["eu"] }, plans]],
  ])("tells %s apart", (_, changed) => {
    expect(sameConstraints([region, plans], changed)).toBe(false);
    expect(sameConstraints(changed, [region, plans])).toBe(false);
  });

  it("keeps a number and its text apart", () => {
    expect(
      sameConstraints(
        [{ filter: "id", operator: "eq", value: 1 }],
        [{ filter: "id", operator: "eq", value: "1" }],
      ),
    ).toBe(false);
  });
});
