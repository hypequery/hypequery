import { compilePortableSqlExpression } from "@hypequery/datasets";
import { describe, expect, it } from "vitest";
import { formulaNodeOf, formulaText, measureFormulaNode, newFormulaNode } from "./formula-builder";
import {
  parseProtocolIdentifier as id,
  parseProtocolQualifiedIdentifier as ref,
  type ProtocolDeploymentMeasure,
} from "@hypequery/protocol";
describe("measure formula builder", () => {
  it.each([
    "revenue - refunds - discounts",
    "revenue / nullIfZero(orders)",
    "round(coalesce(revenue / nullIfZero(orders), 0), 2)",
    "floor(revenue) + ceil(refunds)",
    "(revenue - refunds) * 0.95",
  ])("round-trips Core formula semantics: %s", (text) => {
    const parsed = compilePortableSqlExpression(text);
    expect(parsed.portable).toBe(true);
    if (!parsed.portable) return;
    const node = formulaNodeOf(parsed.expression);
    expect(node).not.toBeNull();
    if (!node) return;
    const regenerated = compilePortableSqlExpression(formulaText(node));
    expect(regenerated.portable).toBe(true);
    if (regenerated.portable) expect(regenerated.expression).toEqual(parsed.expression);
  });
  it("maps saved aliases to actual measure names for the picker", () => {
    const measure: ProtocolDeploymentMeasure = {
      kind: "derived",
      name: id("ratio"),
      uses: [
        { alias: id("sales"), measure: id("revenue") },
        { alias: id("n"), measure: id("orders") },
      ],
      expression: {
        kind: "binary",
        operator: "divide",
        left: { kind: "reference", name: ref("sales") },
        right: { kind: "reference", name: ref("n") },
      },
    };
    const node = measureFormulaNode(measure)!;
    expect(formulaText(node)).toBe("(revenue / orders)");
  });
  it("changes an arithmetic operation without replacing its selected measures", () => {
    const original = newFormulaNode("add", "orders", { kind: "measure", name: "revenue" });
    expect(formulaText(newFormulaNode("multiply", "other", original))).toBe("(revenue * orders)");
  });
  it("uses the datasets nullIfZero helper for new divisions", () => {
    expect(
      formulaText(newFormulaNode("divide", "orders", { kind: "measure", name: "revenue" })),
    ).toBe("(revenue / nullIfZero(orders))");
  });
  it("does not turn a number input into an unpicked expression", () => {
    expect(formulaText({ kind: "number", text: "revenue + orders" })).toBe("");
    expect(formulaText({ kind: "number", text: "Infinity" })).toBe("");
  });
  it("preserves unsupported expressions instead of silently converting them", () => {
    const parsed = compilePortableSqlExpression("revenue > orders");
    expect(parsed.portable).toBe(true);
    if (parsed.portable) expect(formulaNodeOf(parsed.expression)).toBeNull();
  });
});
