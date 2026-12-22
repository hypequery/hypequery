/**
 * A `%term%` pattern that matches `term` literally: `%`, `_` and the escape
 * character itself are escaped, so a search box can't turn into a wildcard.
 */
export function containsLikePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, "\\$&")}%`;
}
