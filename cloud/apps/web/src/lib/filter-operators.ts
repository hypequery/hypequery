export const FILTER_OPERATORS = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "notIn",
  "between",
  "like",
  "isNull",
  "isNotNull",
] as const;

/** Column types each comparison needs; the rest compare any type. */
export const OPERATOR_COLUMN_TYPES: Partial<Record<string, readonly string[]>> = {
  like: ["string"],
  gt: ["number", "timestamp"],
  gte: ["number", "timestamp"],
  lt: ["number", "timestamp"],
  lte: ["number", "timestamp"],
  between: ["number", "timestamp"],
};

/** The operators a filter on a column of `type` may allow. */
export function filterOperatorsFor(type: string | null): readonly string[] {
  return FILTER_OPERATORS.filter((operator) => {
    const allowed = OPERATOR_COLUMN_TYPES[operator];
    return type !== null && (!allowed || allowed.includes(type));
  });
}

/** Value operators implied by a filterable dimension; null checks remain opt-in. */
export function defaultFilterOperators(type: string): (typeof FILTER_OPERATORS)[number][] {
  const allowed = new Set(filterOperatorsFor(type));
  return FILTER_OPERATORS.filter(
    (operator) => operator !== "isNull" && operator !== "isNotNull" && allowed.has(operator),
  );
}
