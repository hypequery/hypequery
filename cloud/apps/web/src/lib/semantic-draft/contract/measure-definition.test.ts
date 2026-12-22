import { describe, expect, it } from "vitest";
import { definitionOf, withDefinition } from "./measure-definition";
import type { MeasureEdit } from "./measure-input";

const base: MeasureEdit = {
  originalName: "revenue",
  name: "revenue",
  type: "sum",
  field: "amount",
  formula: "",
  label: "Revenue",
  description: "",
  format: "",
  currency: "",
};

describe("measure definitions", () => {
  it("round-trips a base measure and a formula", () => {
    expect(definitionOf(base)).toBe("sum(amount)");
    expect(definitionOf({ ...base, type: "derived", formula: "revenue - refunds" })).toBe(
      "revenue - refunds",
    );
  });

  it("shows and reads argMax/argMin's column and a percentile's level", () => {
    const argMax = { ...base, type: "argMax", argField: "created_at" };
    expect(definitionOf(argMax)).toBe("argMax(amount, created_at)");
    expect(definitionOf({ ...base, type: "percentile", level: "0.9" })).toBe(
      "percentile(amount, 0.9)",
    );
    expect(withDefinition(argMax, "latest", " argMin( amount , updated_at ) ")).toMatchObject({
      name: "latest",
      type: "argMin",
      field: "amount",
      argField: "updated_at",
      originalName: "revenue",
    });
    expect(withDefinition(base, "p90", "percentile(amount, 0.9)")).toMatchObject({
      type: "percentile",
      level: "0.9",
    });
    const plain = withDefinition(argMax, "total", "sum(amount)");
    expect(plain).toMatchObject({ type: "sum", field: "amount" });
    expect(plain).not.toHaveProperty("argField");
  });

  it("reads anything else as a derived formula", () => {
    expect(withDefinition(base, "net", "revenue - refunds - discounts")).toMatchObject({
      type: "derived",
      field: "",
      formula: "revenue - refunds - discounts",
    });
    expect(withDefinition(base, "x", "nullIf(orders)")).toMatchObject({ type: "derived" });
  });
});
