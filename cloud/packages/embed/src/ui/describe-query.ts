import type { DatasetQuery } from "../protocol";
import type { QueryCalculation, QueryFormulaArgument } from "./dashboard/lib/calculations";

/** A comparison filter as the semantic query carries it. */
type Comparison = {
  readonly operator: string;
  readonly left?: { readonly name?: string };
  readonly right?: { readonly value?: unknown };
};

/** A query filter: a comparison, or an and/or/not group of filters (RFC 0029). */
type LogicalFilter =
  | {
      readonly kind: "logical";
      readonly operator: "and" | "or";
      readonly operands: readonly Filter[];
    }
  | { readonly kind: "logical"; readonly operator: "not"; readonly operand: Filter };
type Filter = Comparison | LogicalFilter;

const OPERATORS: Record<string, string> = {
  eq: "is",
  neq: "is not",
  gt: "is more than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
  in: "is one of",
  notIn: "is not one of",
  between: "is between",
  like: "matches",
  isNull: "is not set",
  isNotNull: "is set",
  inDateRange: "is in",
};
/** Each comparison's opposite, so "not" reads plainly; SQL's NULL rules treat both alike. */
const NEGATED: Record<string, string> = {
  eq: "neq",
  neq: "eq",
  in: "notIn",
  notIn: "in",
  isNull: "isNotNull",
  isNotNull: "isNull",
  gt: "lte",
  lte: "gt",
  gte: "lt",
  lt: "gte",
};
const ARITHMETIC = { add: "+", subtract: "−", multiply: "×", divide: "÷" } as const;

/** A list a filter's tagged literal or a having condition's array carries, else null. */
function listOf(value: unknown): readonly unknown[] | null {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object" && "$hypequery" in value)
    return (value as { $hypequery: { values: readonly unknown[] } }).$hypequery.values;
  return null;
}

function literal(value: unknown): string {
  const values = listOf(value);
  if (values) return values.map(literal).join(", ");
  return typeof value === "string" ? `“${value}”` : String(value);
}

/** An operator and its value in words: `is between 10 and 20`, `is one of “a”, “b”`. */
function condition(operator: string, value: unknown): string {
  const values = listOf(value);
  const operand =
    operator === "between" && values?.length === 2
      ? `${literal(values[0])} and ${literal(values[1])}`
      : literal(value);
  return `${OPERATORS[operator] ?? operator} ${operand}`;
}

const isLogical = (filter: unknown): filter is LogicalFilter =>
  Boolean(filter && typeof filter === "object" && "kind" in filter && filter.kind === "logical");

/**
 * One filter in plain words, e.g. `Carrier is “DHL”`, `Order date is in the
 * last 3 months`, or `(Country is “US” or Device is “mobile”)`.
 */
export function describeFilter(
  filter: unknown,
  label: (name: string) => string = (name) => name,
): string {
  if (!filter || typeof filter !== "object") return "an unsupported filter";
  if (isLogical(filter)) {
    if (filter.operator === "not") {
      const operand = filter.operand;
      // A negated comparison reads as its opposite: "plan is set", "country is not “US”".
      if (!isLogical(operand)) {
        const opposite = NEGATED[operand.operator];
        if (opposite) return describeFilter({ ...operand, operator: opposite }, label);
      }
      const inner = describeFilter(operand, label);
      return `not ${inner.startsWith("(") ? inner : `(${inner})`}`;
    }
    if (!Array.isArray(filter.operands) || filter.operands.length === 0)
      return "an unsupported filter";
    const parts = filter.operands.map((operand) => describeFilter(operand, label));
    return `(${parts.join(` ${filter.operator} `)})`;
  }
  const candidate = filter as Comparison;
  const name = candidate.left?.name;
  if (typeof name !== "string" || typeof candidate.operator !== "string")
    return "an unsupported filter";
  const field = label(name);
  const words = OPERATORS[candidate.operator] ?? candidate.operator;
  if (!candidate.right || !("value" in candidate.right)) return `${field} ${words}`;
  // A relative range reads as words: "is in the last 3 months", "is in year to date".
  if (candidate.operator === "inDateRange") {
    const range = String(candidate.right.value);
    const article = /^(last|this) /.test(range) ? "the " : "";
    return `${field} ${words} ${article}${range}`;
  }
  return `${field} ${condition(candidate.operator, candidate.right.value)}`;
}

/** A filter at the top of a query, without the outer brackets of an and/or group. */
const topFilter = (filter: unknown) => describeFilter(filter).replace(/^\((.*)\)$/, "$1");

const plural = (amount: number, unit: string) => `${amount} ${unit}${amount === 1 ? "" : "s"}`;

function formulaText(argument: QueryFormulaArgument): string {
  if (typeof argument === "string") return argument;
  if (typeof argument === "number") return String(argument);
  const args = argument.args.map(formulaText);
  if (argument.op in ARITHMETIC)
    return `(${args[0]} ${ARITHMETIC[argument.op as keyof typeof ARITHMETIC]} ${args[1]})`;
  if (argument.op === "percentChange") return `% change of ${args[0]} from ${args[1]}`;
  return `${argument.op}(${args.join(", ")})`;
}

/** How a nested calculation's `then` reads: "average of revenue per day". */
export const NESTED_READS: Readonly<Record<"sum" | "avg" | "min" | "max", string>> = {
  sum: "total",
  avg: "average",
  min: "lowest",
  max: "highest",
};

/** One calculation in plain words, e.g. `active_users_change_pct: % change from the previous period`. */
export function describeCalculation(entry: QueryCalculation): string {
  if ("filter" in entry)
    return `${entry.name}: ${entry.filter.measure} only where ${entry.filter.where
      .map((where) => describeFilter(where as Filter))
      .join(" and ")}`;
  if ("shift" in entry)
    return `${entry.name}: ${entry.shift.measure} ${plural(entry.shift.amount, entry.shift.unit)} earlier`;
  if ("window" in entry) {
    const { window } = entry;
    if ("trailing" in window)
      return `${entry.name}: ${window.measure} over the trailing ${plural(window.trailing.amount, window.trailing.unit)}`;
    if ("toDate" in window) return `${entry.name}: ${window.measure}, ${window.toDate} to date`;
    return `${entry.name}: ${window.measure}, running total`;
  }
  if ("formula" in entry)
    return `${entry.name}: ${formulaText(entry.formula).replace(/^\((.*)\)$/, "$1")}`;
  if ("compare" in entry) {
    const against =
      entry.compare.to === "previousYear"
        ? "the same period a year earlier"
        : "the previous period";
    return `Compared ${entry.compare.measures.join(", ")} with ${against}: previous value, change and % change`;
  }
  if ("rank" in entry)
    return `${entry.name}: rank by ${entry.rank.measure} (${entry.rank.direction === "asc" ? "lowest" : "highest"} first)${entry.rank.within?.length ? ` within each ${entry.rank.within.join(", ")}` : ""}`;
  if ("share" in entry)
    return `${entry.name}: share of ${entry.share.of?.length ? `each ${entry.share.of.join(", ")}'s` : "the total"} ${entry.share.measure}`;
  if ("total" in entry)
    return `${entry.name}: ${entry.total.of?.length ? `total ${entry.total.measure} for each ${entry.total.of.join(", ")}` : `grand total ${entry.total.measure}`}, on every row`;
  return `${entry.name}: ${NESTED_READS[entry.nested.then]} of ${entry.nested.measure} per ${entry.nested.grain.join(", ")}`;
}

/**
 * How an answer is calculated, in the model's names and plain words: what is
 * measured, how it is split, which rows count. Never SQL.
 */
export function describeQuery(query: DatasetQuery): string[] {
  const lines: string[] = [];
  if (query.measures?.length) lines.push(`Measures: ${query.measures.join(", ")}`);
  const split = [...(query.by ? [`${query.by}`] : []), ...(query.dimensions ?? [])];
  if (split.length) lines.push(`By: ${split.join(", ")}`);
  if (query.timeKey) lines.push(`Over time by ${query.timeKey}`);
  if (query.fill && query.by) lines.push(`Every ${query.by} shown, empty ones included`);
  for (const segment of query.segments ?? []) lines.push(`Only the ${segment} segment`);
  for (const filter of (query.filters ?? []) as readonly Filter[])
    lines.push(`Only where ${topFilter(filter)}`);
  for (const having of query.having ?? [])
    lines.push(`${having.measure} ${condition(having.operator, having.value)}`);
  for (const entry of query.calculations ?? []) lines.push(describeCalculation(entry));
  if (query.timezone) lines.push(`Timezone: ${query.timezone}`);
  if (query.orderBy?.length)
    lines.push(
      `Sorted by ${query.orderBy
        .map(
          (order) => `${order.field} (${order.direction === "asc" ? "lowest" : "highest"} first)`,
        )
        .join(", ")}`,
    );
  if (query.limitBy)
    lines.push(
      `The first ${query.limitBy.n} in each ${query.limitBy.by.join(", ")}, in that order`,
    );
  if (query.other)
    lines.push(
      `The top ${query.other.n} ${query.other.dimension} values by ${query.other.measure}; the rest as “${query.other.label ?? "Other"}”`,
    );
  if (query.limit) lines.push(`At most ${query.limit} rows`);
  for (const transform of query.transforms ?? []) {
    if (transform.op === "derive")
      lines.push(
        `Calculated ${transform.name}: ${transform.left} ${ARITHMETIC[transform.operator]} ${transform.right}`,
      );
    else if (transform.op === "compare")
      lines.push(
        `Compared ${transform.measures.join(", ")}: ${literal(transform.current)} with ${literal(transform.previous)}${transform.groupBy.length ? ` by ${transform.groupBy.join(", ")}` : ""}`,
      );
    else
      lines.push(
        `Top ${transform.limit}${transform.partitionBy.length ? ` within each ${transform.partitionBy.join(", ")}` : ""}, ranked by ${transform.orderBy} (${transform.direction === "asc" ? "lowest" : "highest"} first)`,
      );
  }
  return lines;
}
