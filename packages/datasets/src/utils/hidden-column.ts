/**
 * `base`, or `base` followed by underscores, whichever no selected output
 * already uses. A hidden helper column then never shares a name with a field
 * the caller asked for, which would make the outer SELECT or ORDER BY ambiguous.
 */
export function hiddenColumnName(base: string, taken: Iterable<string>): string {
  const names = new Set(taken);
  let name = base;
  while (names.has(name)) name += '_';
  return name;
}
