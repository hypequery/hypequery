import type { GateIssue } from "../checks/gate-types";

/**
 * The editor field a gate issue belongs beside, for row `row` of a dataset's
 * `items` (dimensions, filters, measures): the path's first key after the
 * row, looked up in `fields` (server key → editor field). Issues on other
 * rows, datasets or keys stay in the summary (null).
 */
export function itemIssueField<F extends string>(
  issue: GateIssue,
  path: { readonly dataset: number; readonly items: string; readonly row: number },
  fields: Readonly<Record<string, F>>,
): F | null {
  const prefix = `$.datasets[${path.dataset}].${path.items}[${path.row}].`;
  if (!issue.path.startsWith(prefix)) return null;
  const key = issue.path.slice(prefix.length).split(/[.[]/)[0]!;
  return Object.hasOwn(fields, key) ? fields[key]! : null;
}

/** Server keys that are editor fields of the same name. */
export const sameNamed = <F extends string>(...names: F[]) =>
  Object.fromEntries(names.map((name) => [name, name])) as Record<F, F>;
