import { stripSqlLiterals } from '../sql-utils.js';

/** A dotted name (quoted parts shown as `~`), then any calls or subscripts (`@`); or one bracketed group. */
const LONE_OPERAND = /^(?:(?:\w+|~+)(?:\.(?:\w+|~+))*@*|@)$/;

/** `sql` with each quoted span as `~` and each bracketed group as one `@`, leaving the code at depth 0. */
function topLevelShape(sql: string): string {
  const stripped = stripSqlLiterals(sql);
  let shape = [...stripped].map((char, index) => (char === sql[index] ? char : '~')).join('');
  for (let previous = ''; previous !== shape;) {
    previous = shape;
    shape = shape.replace(/\([^()[\]]*\)|\[[^()[\]]*\]/g, '@');
  }
  return shape.trim();
}

/**
 * `sql` as the operand of a comparison the planner appends. Field SQL is
 * emitted verbatim, so `a = 1 OR b = 2` compared with a value would read as
 * `a = 1 OR (b = 2 = value)`, and its OR would escape the tenant predicate
 * ANDed beside it. Only a lone column or call is left without parentheses.
 */
export function comparisonOperand(sql: string): string {
  const shape = topLevelShape(sql);
  return LONE_OPERAND.test(shape) && !/^not@/i.test(shape) ? sql : `(${sql})`;
}
