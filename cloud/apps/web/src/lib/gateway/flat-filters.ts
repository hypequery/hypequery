/**
 * Core's client query (`query_dataset` on MCP, a generated client or React on
 * REST) sends each filter flat, as `{ field, operator, value }`, or
 * `{ field, operator }` for a null check (RFC 0023). The semantic operation
 * the app executes carries RFC 0003 predicates instead, and refuses the flat
 * shape. This turns each flat item into the comparison Core's own adapter
 * builds, and each `{and}`/`{or}`/`{not}` group over them (RFC 0029, Core's
 * `DatasetFilterGroup`) into the logical expression Core's adapter builds;
 * anything else, including a predicate already in protocol form, is
 * returned unchanged for the envelope to validate.
 */

const FLAT_KEYS = new Set(["field", "operator", "value"]);
const NULL_CHECKS = new Set(["isNull", "isNotNull"]);
const LIST_OPERATORS = new Set(["in", "notIn"]);

type FlatFilter = { readonly field: string; readonly operator: string; readonly value?: unknown };

/** Exactly Core's client shape: a string field and operator, and nothing else. */
function isFlatFilter(item: unknown): item is FlatFilter {
  if (typeof item !== "object" || item === null || Array.isArray(item)) return false;
  const record = item as Record<string, unknown>;
  const keys = Object.keys(record);
  if (!keys.every((key) => FLAT_KEYS.has(key))) return false;
  if (typeof record.field !== "string" || typeof record.operator !== "string") return false;
  // A null check carries no value, and every other operator needs one.
  return NULL_CHECKS.has(record.operator) ? !("value" in record) : "value" in record;
}

/** An array value as RFC 0001's tagged form: the only list literal the protocol accepts. */
function tagged(type: "array" | "tuple", values: readonly unknown[]) {
  return { $hypequery: { type, version: 1, values: [...values] } };
}

function literalFor(filter: FlatFilter): unknown {
  const { operator, value } = filter;
  if (!Array.isArray(value)) return value;
  // RFC 0003: `between` bounds are a two-item tuple; `in` and `notIn` take an array.
  if (operator === "between") return tagged("tuple", value);
  if (LIST_OPERATORS.has(operator)) return tagged("array", value);
  return value;
}

function comparisonFor(filter: FlatFilter) {
  const left = { kind: "reference", name: filter.field };
  if (NULL_CHECKS.has(filter.operator))
    return { kind: "comparison", operator: filter.operator, left };
  return {
    kind: "comparison",
    operator: filter.operator,
    left,
    right: { kind: "literal", value: literalFor(filter) },
  };
}

/** Core's `DatasetFilterGroup`: exactly one of `and`, `or` (a list) or `not` (one node). */
function groupOf(
  item: unknown,
): { readonly key: "and" | "or" | "not"; readonly value: unknown } | null {
  if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
  const keys = Object.keys(item);
  if (keys.length !== 1) return null;
  const key = keys[0]!;
  const value = (item as Record<string, unknown>)[key];
  if ((key === "and" || key === "or") && Array.isArray(value)) return { key, value };
  if (key === "not") return { key, value };
  return null;
}

/** Bounds the walk; Core refuses expressions deeper than 16 nodes anyway. */
const MAX_GROUP_DEPTH = 32;

/** One filter node in protocol form: a flat comparison or a group of them; else unchanged. */
function protocolNode(item: unknown, depth: number): unknown {
  if (isFlatFilter(item)) return comparisonFor(item);
  const group = depth < MAX_GROUP_DEPTH ? groupOf(item) : null;
  if (!group) return item;
  if (group.key === "not")
    return { kind: "logical", operator: "not", operand: protocolNode(group.value, depth + 1) };
  // As Core's adapter does: a one-item group is its item, since `and`/`or` take two or more.
  const items = group.value as unknown[];
  if (items.length === 1) return protocolNode(items[0], depth + 1);
  return {
    kind: "logical",
    operator: group.key,
    operands: items.map((operand) => protocolNode(operand, depth + 1)),
  };
}

/**
 * A query's `filters` with every flat client item, and every group of them,
 * in protocol form. Not a list is returned as is, so the envelope refuses it
 * rather than this guessing what was meant.
 */
export function protocolFilters(filters: unknown): unknown {
  if (!Array.isArray(filters)) return filters;
  return filters.map((item) => protocolNode(item, 0));
}

/**
 * A query's `calculations` with each filter calculation's `where` in
 * protocol form, as `filters` are: Core's client sends those comparisons
 * flat too. Anything else is returned unchanged.
 */
export function protocolCalculations(calculations: unknown): unknown {
  if (!Array.isArray(calculations)) return calculations;
  return calculations.map((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return entry;
    const filter = (entry as { filter?: unknown }).filter;
    if (typeof filter !== "object" || filter === null || Array.isArray(filter)) return entry;
    const where = (filter as { where?: unknown }).where;
    if (!Array.isArray(where)) return entry;
    return { ...entry, filter: { ...filter, where: protocolFilters(where) } };
  });
}
