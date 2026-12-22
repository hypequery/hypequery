import type { ProtocolExpression } from "@hypequery/protocol";
import { formatValue, renameReferences } from "@/lib/datasets/format";
import { type AnyMeasure, isDerivedMeasure } from "@/lib/contracts";
export const FORMULA_OPERATIONS = [
  { value: "measure", label: "Measure" },
  { value: "number", label: "Number" },
  { value: "add", label: "Add (+)" },
  { value: "subtract", label: "Subtract (−)" },
  { value: "multiply", label: "Multiply (×)" },
  { value: "divide", label: "Divide (÷)" },
  { value: "nullIfZero", label: "Null if zero" },
  { value: "coalesce", label: "Fallback value" },
  { value: "round", label: "Round" },
  { value: "floor", label: "Round down" },
  { value: "ceil", label: "Round up" },
] as const;
export type FormulaOperation = (typeof FORMULA_OPERATIONS)[number]["value"];
type Arithmetic = "add" | "subtract" | "multiply" | "divide";
type Call = "nullIfZero" | "coalesce" | "round" | "floor" | "ceil";
export type FormulaNode =
  | { kind: "measure"; name: string }
  | { kind: "number"; text: string }
  | { kind: "binary"; operator: Arithmetic; left: FormulaNode; right: FormulaNode }
  | { kind: "call"; function: Call; args: FormulaNode[] };
const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
/** Keep literal inputs literal; incomplete numbers must not become free-form expressions. */
export function formulaText(node: FormulaNode): string {
  switch (node.kind) {
    case "measure":
      return node.name;
    case "number":
      return numeric.test(node.text.trim()) && Number.isFinite(Number(node.text))
        ? node.text.trim()
        : "";
    case "binary":
      return `(${formulaText(node.left)} ${{ add: "+", subtract: "-", multiply: "*", divide: "/" }[node.operator]} ${formulaText(node.right)})`;
    case "call":
      if (
        node.function === "round" &&
        node.args[1] &&
        (node.args[1].kind !== "number" || !/^[+-]?\d+$/.test(node.args[1].text.trim()))
      )
        return `round(${formulaText(node.args[0]!)}, )`;
      return `${node.function}(${node.args.map(formulaText).join(", ")})`;
  }
}
export function operationOf(node: FormulaNode): FormulaOperation {
  return node.kind === "binary" ? node.operator : node.kind === "call" ? node.function : node.kind;
}
export function newFormulaNode(
  operation: FormulaOperation,
  measure: string,
  previous?: FormulaNode,
): FormulaNode {
  const ref: FormulaNode = { kind: "measure", name: measure };
  const left = previous ?? ref;
  if (operation === "measure") return ref;
  if (operation === "number") return { kind: "number", text: "0" };
  if (["add", "subtract", "multiply", "divide"].includes(operation)) {
    if (previous?.kind === "binary") return { ...previous, operator: operation as Arithmetic };
    return {
      kind: "binary",
      operator: operation as Arithmetic,
      left,
      right: operation === "divide" ? { kind: "call", function: "nullIfZero", args: [ref] } : ref,
    };
  }
  return {
    kind: "call",
    function: operation as Call,
    args: [
      previous?.kind === "call" ? previous.args[0]! : left,
      ...(operation === "round"
        ? [{ kind: "number" as const, text: "2" }]
        : operation === "coalesce"
          ? [{ kind: "number" as const, text: "0" }]
          : []),
    ],
  };
}
/** Import only the arithmetic/function vocabulary exposed by the datasets formula API. */
export function formulaNodeOf(expression: ProtocolExpression, depth = 0): FormulaNode | null {
  if (depth > 8) return null;
  switch (expression.kind) {
    case "reference":
      return { kind: "measure", name: expression.name };
    case "literal": {
      const text = formatValue(expression.value);
      return numeric.test(text) ? { kind: "number", text } : null;
    }
    case "binary": {
      const left = formulaNodeOf(expression.left, depth + 1),
        right = formulaNodeOf(expression.right, depth + 1);
      return left && right ? { kind: "binary", operator: expression.operator, left, right } : null;
    }
    case "call": {
      const args = expression.args.map((arg) => formulaNodeOf(arg, depth + 1));
      const count =
        expression.function === "round"
          ? args.length >= 1 && args.length <= 2
          : expression.function === "coalesce"
            ? args.length === 2
            : args.length === 1;
      return count &&
        (expression.function !== "round" ||
          !args[1] ||
          (args[1].kind === "number" && /^[+-]?\d+$/.test(args[1].text.trim()))) &&
        args.every((arg): arg is FormulaNode => Boolean(arg))
        ? { kind: "call", function: expression.function, args }
        : null;
    }
    default:
      return null;
  }
}
export function measureFormulaNode(measure: AnyMeasure | undefined): FormulaNode | null {
  return measure && isDerivedMeasure(measure)
    ? formulaNodeOf(
        renameReferences(
          measure.expression,
          new Map(measure.uses.map((use) => [use.alias, use.measure])),
        ),
      )
    : null;
}

export function formulaDepth(node: FormulaNode): number {
  return node.kind === "binary"
    ? 1 + Math.max(formulaDepth(node.left), formulaDepth(node.right))
    : node.kind === "call"
      ? 1 + Math.max(...node.args.map(formulaDepth))
      : 0;
}
