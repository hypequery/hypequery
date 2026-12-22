import type { ProtocolExpression } from "@hypequery/protocol";
import { plural } from "@/lib/text/format";

/**
 * Plain-text formatting for contract 2 values, expressions and quantities, as
 * people write them. Pure, so every view of a model prints them the same way.
 */

// Values

type TaggedValue = {
  readonly type?: unknown;
  readonly value?: unknown;
  readonly values?: unknown;
  readonly coefficient?: unknown;
  readonly scale?: unknown;
};

/** A decimal's canonical coefficient and scale as a number, e.g. ("-5", 2) → "-0.05". */
export function formatDecimal(coefficient: string, scale: number): string {
  const sign = coefficient.startsWith("-") ? "-" : "";
  const digits = coefficient.replace("-", "").padStart(scale + 1, "0");
  if (!scale) return sign + digits;
  return `${sign}${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

function formatTaggedValue(tag: TaggedValue, original: unknown): string {
  if (Array.isArray(tag.values)) {
    const items = tag.values.map(formatValue);
    return tag.type === "tuple" && items.length === 2
      ? `${items[0]} and ${items[1]}`
      : `(${items.join(", ")})`;
  }
  if (typeof tag.value === "string") {
    return tag.type === "integer" || tag.type === "decimal" ? tag.value : `'${tag.value}'`;
  }
  if (typeof tag.coefficient === "string" && typeof tag.scale === "number") {
    return formatDecimal(tag.coefficient, tag.scale);
  }
  return JSON.stringify(original);
}

/** A canonical value: strings quoted, lists in parentheses, tagged values by their plain value. */
export function formatValue(value: unknown): string {
  if (typeof value === "string") return `'${value}'`;
  if (value === null || typeof value !== "object") return String(value);
  if (Array.isArray(value)) return `(${value.map(formatValue).join(", ")})`;
  const tag = (value as { $hypequery?: TaggedValue }).$hypequery;
  return tag ? formatTaggedValue(tag, value) : JSON.stringify(value);
}

// Expressions

const BINARY_OPERATORS: Record<string, string> = {
  add: "+",
  subtract: "-",
  multiply: "*",
  divide: "/",
};

const COMPARISON_OPERATORS: Record<string, string> = {
  eq: "=",
  neq: "≠",
  gt: ">",
  gte: "≥",
  lt: "<",
  lte: "≤",
  in: "in",
  notIn: "not in",
  between: "between",
  like: "like",
};

/** A comparison operator as its symbol, e.g. `gte` → `≥`. */
export function formatOperator(operator: string): string {
  return COMPARISON_OPERATORS[operator] ?? operator;
}

/** An RFC 0003 expression as a readable formula, e.g. `total / nullIfZero(count)`. */
export function formatExpression(expression: ProtocolExpression, nested = false): string {
  switch (expression.kind) {
    case "reference":
      return expression.name;
    case "literal":
      return formatValue(expression.value);
    case "binary": {
      const text = `${formatExpression(expression.left, true)} ${BINARY_OPERATORS[expression.operator]} ${formatExpression(expression.right, true)}`;
      return nested ? `(${text})` : text;
    }
    case "call":
      return `${expression.function}(${expression.args.map((arg) => formatExpression(arg)).join(", ")})`;
    case "comparison": {
      const left = formatExpression(expression.left, true);
      // Null checks have no right side (RFC 0023): "churned_at is set".
      if (!("right" in expression))
        return `${left} ${expression.operator === "isNull" ? "is not set" : "is set"}`;
      return `${left} ${formatOperator(expression.operator)} ${formatExpression(expression.right, true)}`;
    }
    case "logical": {
      if (expression.operator === "not") return `not ${formatExpression(expression.operand, true)}`;
      const text = expression.operands
        .map((operand) => formatExpression(operand, true))
        .join(` ${expression.operator} `);
      return nested ? `(${text})` : text;
    }
    case "aggregate":
      return `${expression.aggregation}(${expression.field})`;
  }
}

/** The expression with each reference renamed through `names`; unknown names are kept. */
export function renameReferences(
  expression: ProtocolExpression,
  names: ReadonlyMap<string, string>,
): ProtocolExpression {
  const rename = (node: ProtocolExpression): ProtocolExpression => {
    switch (node.kind) {
      case "reference":
        return { ...node, name: (names.get(node.name) ?? node.name) as never };
      case "binary":
        return { ...node, left: rename(node.left), right: rename(node.right) };
      case "comparison":
        return "right" in node
          ? { ...node, left: rename(node.left), right: rename(node.right) }
          : { ...node, left: rename(node.left) };
      case "call":
        return { ...node, args: node.args.map(rename) };
      case "logical":
        return node.operator === "not"
          ? { ...node, operand: rename(node.operand) }
          : { ...node, operands: node.operands.map(rename) };
      default:
        return node;
    }
  };
  return rename(expression);
}

// Quantities

export { plural };

/** A whole number with thousands separators, e.g. 10,000. */
export function formatCount(value: number): string {
  return value.toLocaleString("en");
}

/** Seconds in the largest whole unit, e.g. 3600 → 1 hour. */
export function formatDuration(seconds: number): string {
  if (seconds % 86_400 === 0) return plural(seconds / 86_400, "day");
  if (seconds % 3_600 === 0) return plural(seconds / 3_600, "hour");
  if (seconds % 60 === 0) return plural(seconds / 60, "minute");
  return plural(seconds, "second");
}
