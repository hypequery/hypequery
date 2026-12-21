import type { TileFilter } from "./document";

/** A literal a filter compares with. */
export type FilterScalar = string | number | boolean | null;
type ValuedOperator = Extract<TileFilter, { right: unknown }>["operator"];

/** A list as the protocol carries it, for `in`, `notIn` and `between`. */
export function arrayLiteral(values: readonly FilterScalar[]) {
  return { $hypequery: { type: "array" as const, version: 1 as const, values: [...values] } };
}

/** `name operator value` as a query's comparison filter; a list becomes an array literal. */
export function comparisonFilter(
  name: string,
  operator: ValuedOperator,
  value: FilterScalar | readonly FilterScalar[],
): TileFilter {
  return {
    kind: "comparison",
    operator,
    left: { kind: "reference", name },
    right: {
      kind: "literal",
      value: Array.isArray(value) ? arrayLiteral(value) : (value as FilterScalar),
    },
  };
}
