import type { EmbedConstraint } from "./constraint-schema";

/** One constraint as text that doesn't depend on key order, or on the order of an `in` list. */
function canonical({ filter, operator, value }: EmbedConstraint): string {
  const values = (Array.isArray(value) ? value : [value]).map((item) => JSON.stringify(item));
  return JSON.stringify([filter, operator, [...new Set(values)].sort()]);
}

/**
 * Whether two sets of constraints allow the same rows. Compare with this and
 * never as JSON: Postgres `jsonb` reorders an object's keys, so constraints
 * read back never serialise as they did when they were parsed.
 */
export function sameConstraints(
  a: readonly EmbedConstraint[],
  b: readonly EmbedConstraint[],
): boolean {
  if (a.length !== b.length) return false;
  const right = b.map(canonical).sort();
  return a
    .map(canonical)
    .sort()
    .every((constraint, index) => constraint === right[index]);
}
