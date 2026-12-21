import type {
  ProtocolDatasetFieldType,
  ProtocolDeploymentDatasetAnyVersion,
  ProtocolQualifiedIdentifier,
} from "@hypequery/protocol";
import { protocolTypeOf } from "./field-type";

type DimensionSource = ProtocolDeploymentDatasetAnyVersion["dimensions"][number]["source"];

/** One scalar element of a named `Tuple(name T, …)` column, readable as its own dimension. */
export type TupleElement = {
  /** The dimension field the app uses for it: `column.element`, such as `pickup.city`. */
  readonly field: string;
  readonly column: string;
  readonly element: string;
  /** The element's ClickHouse type. */
  readonly clickHouseType: string;
  readonly type: ProtocolDatasetFieldType;
};

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ELEMENT_SQL = /^tupleElement\(([A-Za-z_][A-Za-z0-9_]*), '([A-Za-z_][A-Za-z0-9_]*)'\)$/;

/** Top-level comma-separated arguments of a type call's argument list. */
function typeArguments(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let escaped = false;
  let current = "";
  for (const char of list) {
    if (quote) {
      // ClickHouse escapes a quote inside a literal with a backslash (`'can\'t'`).
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = "";
    } else if (char === "'" || char === "`" || char === '"') quote = char;
    else if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/**
 * The scalar elements of a named tuple column, in order. Empty for any other
 * column, including unnamed tuples, whose positions carry no name to give a
 * field. Elements without a protocol type or a plain identifier name are left
 * out; so is the whole column when its own name isn't a plain identifier.
 * Mirrors Core's `generate:datasets` (`namedTupleElements`).
 */
export function tupleElementsOf(column: { name: string; type: string }): TupleElement[] {
  if (!IDENTIFIER.test(column.name)) return [];
  let type = column.type.trim();
  for (;;) {
    const wrapped = /^(?:Nullable|LowCardinality)\((.*)\)$/s.exec(type);
    if (!wrapped) break;
    type = wrapped[1]!.trim();
  }
  const tuple = /^Tuple\((.*)\)$/s.exec(type);
  if (!tuple) return [];
  const elements: TupleElement[] = [];
  for (const part of typeArguments(tuple[1]!)) {
    const named = /^(\S+)\s+(.+)$/s.exec(part);
    // Element types have no top-level space before their first `(`, so a part
    // without a name-then-space prefix is an unnamed element.
    if (!named || named[1]!.includes("(")) return [];
    const elementType = protocolTypeOf(named[2]!);
    if (IDENTIFIER.test(named[1]!) && elementType) {
      elements.push({
        field: `${column.name}.${named[1]}`,
        column: column.name,
        element: named[1]!,
        clickHouseType: named[2]!.trim(),
        type: elementType,
      });
    }
  }
  return elements;
}

/** Whether `field` has the `column.element` shape a tuple-element dimension field takes. */
export function isTupleElementField(field: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/.test(field);
}

/** Every tuple element of a table's columns. */
export function tableTupleElements(
  columns: readonly { name: string; type: string }[],
): TupleElement[] {
  return columns.flatMap(tupleElementsOf);
}

/**
 * A table's tuple elements as supported `column.element` columns, for the
 * places that offer a dimension's source column: the dimension editor's
 * column picker and field suggestions. Measures and keys never list them.
 */
export function tupleElementColumns(
  columns: readonly { name: string; type: string }[],
): { name: string; type: string; comment: string; supported: true }[] {
  return tableTupleElements(columns).map((element) => ({
    name: element.field,
    type: element.clickHouseType,
    comment: "",
    supported: true,
  }));
}

/** The element a `column.element` field names on these columns, if any. */
export function findTupleElement(
  columns: readonly { name: string; type: string }[],
  field: string,
): TupleElement | undefined {
  const dot = field.indexOf(".");
  if (dot < 0) return undefined;
  const column = columns.find((item) => item.name === field.slice(0, dot));
  return column ? tupleElementsOf(column).find((element) => element.field === field) : undefined;
}

/**
 * The dimension source that reads one tuple element. This is the one SQL shape
 * the app authors; `tupleElementOfSource` recognises it and nothing else.
 */
export function tupleElementSource(
  field: string,
  type: ProtocolDatasetFieldType,
): Extract<DimensionSource, { kind: "sql-expression" }> {
  if (!isTupleElementField(field)) throw new Error(`"${field}" is not a column.element field.`);
  const [column, element] = field.split(".") as [string, string];
  return {
    kind: "sql-expression",
    dialect: "clickhouse",
    sql: `tupleElement(${column}, '${element}')`,
    output: { kind: type === "timestamp" ? "string" : type },
    dependencies: [column as ProtocolQualifiedIdentifier],
  };
}

/**
 * The `column.element` field a dimension source reads when it is exactly the
 * source `tupleElementSource` builds for its type; null for any other source.
 */
export function tupleElementOfSource(
  source: DimensionSource,
  type: ProtocolDatasetFieldType,
): string | null {
  if (source.kind !== "sql-expression") return null;
  const match = ELEMENT_SQL.exec(source.sql);
  if (!match) return null;
  const field = `${match[1]}.${match[2]}`;
  return sameShape(source, tupleElementSource(field, type)) ? field : null;
}

/** Structural equality of plain JSON values; key order doesn't matter (JSONB reorders keys). */
function sameShape(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameShape(item, right[index]))
    );
  }
  if (left && right && typeof left === "object" && typeof right === "object") {
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every(
        (key) =>
          Object.hasOwn(right, key) &&
          sameShape(
            (left as Record<string, unknown>)[key],
            (right as Record<string, unknown>)[key],
          ),
      )
    );
  }
  return left === right;
}
