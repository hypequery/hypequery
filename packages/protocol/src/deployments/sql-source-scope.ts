/**
 * RFC 0033: the extra rules for a SQL source whose dataset is scoped by a
 * column (the tenant field). The runtime filters the derived table by that
 * column from outside, so the SQL must not be able to put a row from one
 * scope under another scope's value, or fold other scopes' rows into a row.
 *
 * The check is lexical, like the rest of RFC 0028: it refuses every construct
 * that could mix scopes instead of judging whether a use is harmless.
 */
import {
  BLOCK_ROW_FUNCTIONS,
  FROM_SYNTAX_FUNCTIONS,
  IN_FUNCTIONS,
  isLiteralWordToken,
  isNameToken,
  isPunctToken,
  isWordToken,
  type ClickHouseToken,
} from '../sql-expressions/clickhouse-lexer.js';

export type SqlSourceScopeRefusal = {
  readonly reason: 'scoped-subquery' | 'scoped-join' | 'scoped-cross-row' | 'scoped-projection';
  readonly detail: string;
};

/** Set operators that join branches; each branch is checked on its own. */
const SET_OPERATORS = new Set(['UNION', 'EXCEPT', 'INTERSECT']);
/**
 * Words that compute over, or choose between, more than one row of the
 * branch: windows, totals and rollups, and row limits that keep a row
 * depending on how many rows other scopes have.
 */
const CROSS_ROW_WORDS = new Set([
  'OVER', 'WINDOW', 'QUALIFY', 'TOTALS', 'ROLLUP', 'CUBE', 'GROUPING', 'FILL', 'LIMIT', 'OFFSET', 'FETCH',
]);
/** Column transformers and matchers that rewrite or select columns wholesale. */
const PROJECTION_WORDS = new Set(['APPLY', 'COLUMNS']);
/**
 * Words after which a name is not an implicit alias. Anything else that ends
 * an operand (a name, literal or closing bracket) makes a following name an
 * alias, which ClickHouse resolves before the column of the same name.
 */
const NON_OPERAND_WORDS = new Set([
  'SELECT', 'DISTINCT', 'ALL', 'FROM', 'WHERE', 'PREWHERE', 'BY', 'AND', 'OR', 'NOT', 'XOR', 'ON', 'USING',
  'IN', 'IS', 'WHEN', 'THEN', 'ELSE', 'CASE', 'AS', 'LIKE', 'ILIKE', 'BETWEEN', 'JOIN', 'ARRAY', 'LEFT',
  'HAVING', 'GROUP', 'ORDER', 'LIMIT', 'OFFSET', 'SAMPLE', 'FINAL', 'GLOBAL', 'INTERVAL', 'UNION', 'EXCEPT',
  'INTERSECT', 'WITH', 'QUALIFY', 'ASC', 'DESC', 'NULLS', 'FIRST', 'LAST', 'TOP', 'TIES', 'FILL', 'TO', 'STEP',
]);

const refuse = (reason: SqlSourceScopeRefusal['reason'], detail: string): SqlSourceScopeRefusal => (
  Object.freeze({ reason, detail })
);

/** True when the token ends an operand, so a name right after it is an implicit alias. */
function endsOperand(token: ClickHouseToken | undefined): boolean {
  if (token === undefined) return false;
  if (token.kind === 'string' || token.kind === 'number' || token.kind === 'quoted') return true;
  if (token.kind === 'punct') return token.text === ')' || token.text === ']';
  return !NON_OPERAND_WORDS.has(token.upper);
}

/** The text a name token stands for: the word as written, or the unquoted identifier. */
const nameText = (token: ClickHouseToken | undefined) => (isNameToken(token) ? token.text : undefined);

/** Splits the statement into set-operation branches at parenthesis depth 0. */
function splitBranches(tokens: readonly ClickHouseToken[]): ClickHouseToken[][] {
  const branches: ClickHouseToken[][] = [[]];
  let depth = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (isPunctToken(token, '(')) depth += 1;
    if (isPunctToken(token, ')')) depth -= 1;
    if (depth === 0 && token.kind === 'word' && SET_OPERATORS.has(token.upper)) {
      if (isWordToken(tokens[index + 1], 'ALL') || isWordToken(tokens[index + 1], 'DISTINCT')) index += 1;
      branches.push([]);
      continue;
    }
    branches[branches.length - 1]!.push(token);
  }
  return branches;
}

/** The projection items of one branch: from after SELECT to its FROM, split at top-level commas. */
function projectionItems(branch: readonly ClickHouseToken[]): ClickHouseToken[][] | SqlSourceScopeRefusal {
  if (!isWordToken(branch[0], 'SELECT')) return refuse('scoped-projection', nameText(branch[0]) ?? 'FROM');
  let index = 1;
  if (isWordToken(branch[index], 'DISTINCT') || isWordToken(branch[index], 'ALL')) index += 1;
  // DISTINCT ON keeps one row per key across scopes; TOP limits rows across them.
  if (isWordToken(branch[index - 1], 'DISTINCT') && isWordToken(branch[index], 'ON')) {
    return refuse('scoped-cross-row', 'DISTINCT ON');
  }
  if (isWordToken(branch[index], 'TOP')) return refuse('scoped-cross-row', 'TOP');
  const items: ClickHouseToken[][] = [[]];
  let depth = 0;
  for (; index < branch.length; index += 1) {
    const token = branch[index]!;
    if (isPunctToken(token, '(') || isPunctToken(token, '[')) depth += 1;
    if (isPunctToken(token, ')') || isPunctToken(token, ']')) depth -= 1;
    if (depth === 0 && isWordToken(token, 'FROM')) return items;
    if (depth === 0 && isPunctToken(token, ',')) {
      items.push([]);
      continue;
    }
    items[items.length - 1]!.push(token);
  }
  return items;
}

/**
 * A pass-through item is a column reference, optionally qualified and
 * optionally renamed: `tenant_id`, `e.tenant_id`, `` `tenant_id` AS tid ``.
 * Returns the referenced column and the item's output name.
 */
function passThrough(item: readonly ClickHouseToken[]): { column: string; output: string; renamed: boolean } | undefined {
  let index = 0;
  let column = nameText(item[index]);
  if (column === undefined || isPunctToken(item[index + 1], '(')) return undefined;
  index += 1;
  while (isPunctToken(item[index], '.')) {
    column = nameText(item[index + 1]);
    if (column === undefined) return undefined;
    index += 2;
  }
  if (index === item.length) return { column, output: column, renamed: false };
  if (isWordToken(item[index], 'AS') && index + 2 === item.length) {
    const output = nameText(item[index + 1]);
    return output === undefined ? undefined : { column, output, renamed: true };
  }
  return undefined;
}

/**
 * True when the item has a top-level `*` or `t.*`. Its expansion depends on
 * the table's columns, so the item's index says nothing about where the
 * scoped column lands in a UNION's positional result.
 */
function hasStar(item: readonly ClickHouseToken[]): boolean {
  let depth = 0;
  for (let index = 0; index < item.length; index += 1) {
    const token = item[index]!;
    if (isPunctToken(token, '(') || isPunctToken(token, '[')) depth += 1;
    if (isPunctToken(token, ')') || isPunctToken(token, ']')) depth -= 1;
    if (depth === 0 && isPunctToken(token, '*') && (index === 0 || isPunctToken(item[index - 1], '.'))) return true;
  }
  return false;
}

/** Names the branch defines as aliases: after AS, or implicitly after an operand. */
function branchAliases(branch: readonly ClickHouseToken[]): Map<string, number> {
  const aliases = new Map<string, number>();
  for (let index = 1; index < branch.length; index += 1) {
    const name = nameText(branch[index]);
    if (name === undefined) continue;
    if (branch[index]!.kind === 'word' && NON_OPERAND_WORDS.has((branch[index] as { upper: string }).upper)) continue;
    // `a.b` is one reference, not `a` followed by an alias.
    if (isPunctToken(branch[index - 1], '.')) continue;
    if (isWordToken(branch[index - 1], 'AS') || endsOperand(branch[index - 1])) {
      aliases.set(name, (aliases.get(name) ?? 0) + 1);
    }
  }
  return aliases;
}

/** Refuses constructs that read more than one table or more than one row per output row. */
function checkBranchReads(branch: readonly ClickHouseToken[]): SqlSourceScopeRefusal | undefined {
  // Which frames are the argument list of a FROM-syntax function (EXTRACT(… FROM …)).
  const fromCalls: boolean[] = [false];
  let clause: string | undefined;
  for (let index = 0; index < branch.length; index += 1) {
    const token = branch[index]!;
    if (token.kind === 'punct') {
      if (token.text === '(') {
        const previous = branch[index - 1];
        fromCalls.push(previous?.kind === 'word' && FROM_SYNTAX_FUNCTIONS.has(previous.upper));
      } else if (token.text === ')') {
        fromCalls.pop();
      } else if (token.text === ',' && fromCalls.length === 1 && clause === 'FROM') {
        return refuse('scoped-join', ',');
      }
      continue;
    }
    // Function calls, quoted or not: ClickHouse resolves `` `neighbor`(…) `` as neighbor.
    if (isNameToken(token) && isPunctToken(branch[index + 1], '(')) {
      const lower = token.text.toLowerCase();
      if (BLOCK_ROW_FUNCTIONS.has(lower)) return refuse('scoped-cross-row', token.text);
      // `x IN (…)` is the operator, checked below; `notIn(x, t)` is a function
      // form whose second argument can name a table.
      const previous = branch[index - 1];
      const operator = token.kind === 'word' && token.upper === 'IN'
        && (endsOperand(previous) || isWordToken(previous, 'NOT') || isWordToken(previous, 'GLOBAL'));
      if (!operator && IN_FUNCTIONS.has(lower)) return refuse('scoped-join', token.text);
    }
    if (token.kind !== 'word') continue;
    const upper = token.upper;
    const nested = fromCalls.length > 1;
    if (upper === 'SELECT' && (nested || index > 0)) return refuse('scoped-subquery', 'SELECT');
    if (upper === 'WITH') {
      const next = branch[index + 1];
      if (next?.kind === 'word' && CROSS_ROW_WORDS.has(next.upper)) return refuse('scoped-cross-row', `WITH ${next.upper}`);
      return refuse('scoped-subquery', 'WITH');
    }
    if (upper === 'FROM') {
      if (fromCalls[fromCalls.length - 1]) continue;
      if (nested) return refuse('scoped-subquery', 'FROM');
      if (clause === 'FROM') return refuse('scoped-join', 'FROM');
      clause = 'FROM';
      if (isPunctToken(branch[index + 1], '(')) return refuse('scoped-subquery', 'FROM (');
      continue;
    }
    if (upper === 'JOIN') {
      if (isWordToken(branch[index - 1], 'ARRAY')) continue;
      return refuse('scoped-join', 'JOIN');
    }
    // `x IN t` and `x IN (t)` read a whole table; the base checker found them.
    if (upper === 'IN') {
      let start = index + 1;
      while (isPunctToken(branch[start], '(')) start += 1;
      if (isNameToken(branch[start]) && !isLiteralWordToken(branch[start]) && !isPunctToken(branch[start + 1], '(')) {
        let end = start + 1;
        while (isPunctToken(branch[end], '.') && isNameToken(branch[end + 1])) end += 2;
        if (start === index + 1 || isPunctToken(branch[end], ')')) return refuse('scoped-join', 'IN');
      }
    }
    if (CROSS_ROW_WORDS.has(upper)) return refuse('scoped-cross-row', upper);
    if (PROJECTION_WORDS.has(upper)) return refuse('scoped-projection', upper);
    if (['WHERE', 'PREWHERE', 'GROUP', 'HAVING', 'ORDER', 'SAMPLE', 'ARRAY'].includes(upper)) clause = upper;
  }
  return undefined;
}

/**
 * Check a lexed SQL source against the scoped-source rules. Returns the first
 * refusal, or undefined when every branch keeps each row in its own scope.
 */
export function checkSqlSourceScope(
  tokens: readonly ClickHouseToken[],
  scopedColumns: readonly string[],
): SqlSourceScopeRefusal | undefined {
  const branches = splitBranches(tokens);
  const positions = new Map<string, number>();
  for (const [branchIndex, branch] of branches.entries()) {
    const reads = checkBranchReads(branch);
    if (reads) return reads;
    const items = projectionItems(branch);
    if (!Array.isArray(items)) return items;
    if (items.some(hasStar)) return refuse('scoped-projection', '*');
    const aliases = branchAliases(branch);
    for (const scoped of scopedColumns) {
      let position = positions.get(scoped);
      if (branchIndex === 0) {
        // The first branch names the derived table's columns.
        const found = items.flatMap((item, index) => (passThrough(item)?.output === scoped ? [index] : []));
        if (found.length !== 1) return refuse('scoped-projection', scoped);
        position = found[0]!;
        positions.set(scoped, position);
      }
      const item = items[position!];
      const through = item === undefined ? undefined : passThrough(item);
      // Every branch names the scoped column at its position, as `tenant_id`,
      // `t.tenant_id` or `org AS tenant_id`, so a branch can't relabel by position.
      if (through === undefined || through.output !== scoped) return refuse('scoped-projection', scoped);
      // The referenced column must be the table's, not an alias the branch
      // defines; `tenant_id AS tenant_id` names itself and is fine. No other
      // expression may claim the scoped column's output name either.
      const own = through.renamed ? 1 : 0;
      if ((aliases.get(through.column) ?? 0) > (through.output === through.column ? own : 0)) {
        return refuse('scoped-projection', through.column);
      }
      if ((aliases.get(through.output) ?? 0) > own) return refuse('scoped-projection', through.output);
    }
  }
  return undefined;
}
