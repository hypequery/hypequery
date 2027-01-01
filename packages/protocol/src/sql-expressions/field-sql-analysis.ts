/**
 * RFC 0033: the checker for author SQL inside a dataset field (a dimension's
 * or measure's `sql`). The runtime emits that SQL verbatim into a query whose
 * tenant predicate and other row scope sit outside it, so the SQL must only
 * read the current row of the dataset's own source. The check is lexical, as
 * in RFC 0028: it refuses every construct that could read anything else.
 */
import {
  BLOCK_ROW_FUNCTIONS,
  FROM_SYNTAX_FUNCTIONS,
  IN_FUNCTIONS,
  hasClickHouseControlCharacter,
  isNameToken,
  isOutOfBandFunction,
  isPunctToken,
  isWordToken,
  tokenizeClickHouseSql,
  type ClickHouseToken,
} from './clickhouse-lexer.js';

/** Why field SQL was refused. Stable: datasets maps each to a message. */
export type ProtocolFieldSqlRefusal =
  | 'empty'
  | 'invalid-character'
  | 'unterminated-literal'
  | 'multiple-statements'
  | 'comment'
  | 'placeholder'
  | 'unbalanced-parentheses'
  /** A query keyword (`SELECT`, `FROM`, `JOIN`, `UNION`, …): field SQL is one expression. */
  | 'forbidden-keyword'
  /** An alias (`AS name` outside CAST, or `expr name`): ClickHouse aliases are query-wide. */
  | 'alias'
  /** A function that reads outside the current row, or a qualified function name. */
  | 'forbidden-function'
  /** `x IN t` / `x IN (t)`: the right side of IN must be a list of literals. */
  | 'table-reference'
  /** `q.column` where `q` is neither the dataset's source nor a lambda parameter. */
  | 'foreign-qualifier'
  /** A column the expression reads that its dependencies don't declare. */
  | 'undeclared-column';

export type ProtocolFieldSqlAnalysis =
  | {
    readonly ok: true;
    /** Columns the expression reads, unquoted, without qualifiers, in first-reference order. */
    readonly columns: readonly string[];
    /** Qualifiers it uses (`orders` in `orders.amount`), unquoted and dot-joined. */
    readonly qualifiers: readonly string[];
    /**
     * Names it reads without a qualifier, in first-reference order. Includes a
     * keyword used where a column could stand (`hour` in `hour * 2`), which
     * `columns` leaves out. Empty means no name can bind to another table.
     */
    readonly unqualified: readonly string[];
  }
  | {
    readonly ok: false;
    readonly reason: ProtocolFieldSqlRefusal;
    /** The word, function, qualifier or column the refusal is about, when there is one. */
    readonly detail?: string;
  };

export interface ProtocolFieldSqlAnalysisOptions {
  /**
   * The field's declared dependencies. Every column the SQL reads must be one
   * of them, compared with a dependency's last segment or its whole text.
   * Omit to skip the coverage check (a code-first field without dependencies).
   */
  readonly dependencies?: readonly string[];
  /**
   * Qualifiers that name the dataset's own source. Omit to skip the check;
   * `analysis.qualifiers` still lists what the SQL uses.
   */
  readonly qualifiers?: readonly string[];
}

/** Query keywords: none has a meaning inside one row-level expression. */
const FORBIDDEN_WORDS = new Set([
  'SELECT', 'WITH', 'FROM', 'JOIN', 'UNION', 'EXCEPT', 'INTERSECT', 'WHERE', 'PREWHERE', 'HAVING', 'GROUP',
  'LIMIT', 'OFFSET', 'QUALIFY', 'WINDOW', 'FINAL', 'SAMPLE', 'SETTINGS', 'FORMAT', 'INTO', 'OUTFILE',
  'EXPLAIN', 'DESCRIBE', 'SHOW',
]);

/**
 * Functions refused on top of the out-of-band ones (dict*, joinGet, file, …):
 * the function forms of IN, which can name a table; `arrayJoin`, which
 * multiplies the rows predicates were applied to; and `COLUMNS`, which reads
 * columns by pattern. Lowercase.
 */
const ROW_ESCAPING_FUNCTIONS = new Set([...IN_FUNCTIONS, 'arrayjoin', 'columns']);

const INTERVAL_UNITS = [
  'NANOSECOND', 'MICROSECOND', 'MILLISECOND', 'SECOND', 'MINUTE', 'HOUR', 'DAY', 'WEEK', 'MONTH', 'QUARTER', 'YEAR',
];

/**
 * Words that may follow an operand. A non-keyword name right after an operand
 * is an implicit alias, and is refused.
 */
const INFIX_KEYWORDS = new Set([
  'AND', 'OR', 'XOR', 'NOT', 'IS', 'IN', 'GLOBAL', 'LIKE', 'ILIKE', 'BETWEEN', 'ESCAPE', 'MOD', 'DIV',
  'ASC', 'DESC', 'ASCENDING', 'DESCENDING', 'NULLS', 'COLLATE', 'FOR', 'PLACING', 'FROM', 'AS',
  'THEN', 'WHEN', 'ELSE', 'END', 'OVER', 'ORDER', 'ROWS', 'RANGE', 'GROUPS', 'PRECEDING', 'FOLLOWING',
  'RESPECT', 'IGNORE', ...INTERVAL_UNITS,
]);

/**
 * Words ClickHouse reads as keywords or literals in an expression. They are
 * not column references, so they need no dependency.
 */
const EXPRESSION_KEYWORDS = new Set([
  ...INFIX_KEYWORDS,
  'NULL', 'TRUE', 'FALSE', 'INF', 'NAN', 'CASE', 'DISTINCT', 'ALL', 'INTERVAL', 'PARTITION', 'BY',
  'FIRST', 'LAST', 'UNBOUNDED', 'CURRENT', 'ROW', 'BOTH', 'LEADING', 'TRAILING',
  ...INTERVAL_UNITS.map(unit => `${unit}S`),
]);

/** Keywords that end an operand, so a following name would be an implicit alias. */
const OPERAND_KEYWORDS = new Set(['NULL', 'TRUE', 'FALSE', 'INF', 'NAN', 'END', 'ROW', 'FOLLOWING', 'PRECEDING']);

/** Keywords that are always a literal, so never a column. */
const LITERAL_KEYWORDS = new Set(['NULL', 'TRUE', 'FALSE']);

/** Keywords that open an operand. */
const OPERAND_OPENERS = new Set(['CASE', 'NOT', 'DISTINCT', 'INTERVAL']);

/** Words that open a typed literal (`DATE '2026-01-01'`) when a string follows. */
const LITERAL_PREFIXES = new Set(['DATE', 'TIMESTAMP', 'TIME']);

type Refusal = Extract<ProtocolFieldSqlAnalysis, { ok: false }>;

const refuse = (reason: ProtocolFieldSqlRefusal, detail?: string): Refusal => (
  Object.freeze(detail === undefined ? { ok: false, reason } : { ok: false, reason, detail })
);

interface Frame {
  /** Opened by a FROM-syntax function such as EXTRACT, so FROM is part of its arguments. */
  fromCall: boolean;
  /** Opened by CAST, so `AS` introduces the target type. */
  cast: boolean;
  /** Inside a type name (after CAST's AS or `::`): words are type syntax, not columns. */
  type: boolean;
}

/** A lambda's parameters and the token range, parameters through body, where they are in scope. */
interface LambdaScope {
  readonly names: ReadonlySet<string>;
  readonly start: number;
  /** Exclusive: the `,` or closing bracket that ends the lambda's argument. */
  readonly end: number;
}

/**
 * Lambdas: `x -> …` and `(x, y) -> …`. A parameter is not a column reference,
 * but only inside its own lambda: the same name after the lambda's argument
 * ends is the source column again.
 */
function lambdaScopes(tokens: readonly ClickHouseToken[]): LambdaScope[] {
  const scopes: LambdaScope[] = [];
  for (let index = 1; index < tokens.length; index += 1) {
    if (!isPunctToken(tokens[index], '->')) continue;
    const names = new Set<string>();
    const previous = tokens[index - 1];
    let start = index - 1;
    if (isNameToken(previous)) {
      names.add(previous.text);
    } else if (isPunctToken(previous, ')')) {
      let back = index - 2;
      for (; back >= 0 && !isPunctToken(tokens[back], '('); back -= 1) {
        const token = tokens[back];
        if (isNameToken(token)) names.add(token.text);
        else if (!isPunctToken(token, ',')) break;
      }
      start = Math.max(back, 0);
    } else {
      continue;
    }
    // The body runs to the end of the enclosing argument: a `,` or closing
    // bracket at the lambda's own depth.
    let end = index + 1;
    for (let depth = 0; end < tokens.length; end += 1) {
      const token = tokens[end];
      if (isPunctToken(token, '(') || isPunctToken(token, '[')) depth += 1;
      else if (isPunctToken(token, ')') || isPunctToken(token, ']')) {
        if (depth === 0) break;
        depth -= 1;
      } else if (depth === 0 && isPunctToken(token, ',')) break;
    }
    scopes.push({ names, start, end });
  }
  return scopes;
}

const inLambdaScope = (scopes: readonly LambdaScope[], name: string, index: number) => (
  scopes.some(scope => index >= scope.start && index < scope.end && scope.names.has(name))
);

/** True when the token ends an operand: a name, literal, or closing bracket. */
function endsOperand(token: ClickHouseToken | undefined): boolean {
  if (token === undefined) return false;
  if (token.kind === 'string' || token.kind === 'number' || token.kind === 'quoted') return true;
  if (token.kind === 'punct') return token.text === ')' || token.text === ']';
  return !EXPRESSION_KEYWORDS.has(token.upper) || OPERAND_KEYWORDS.has(token.upper);
}

/** True when the token at `index` completes an operand, counting an interval's unit. */
function operandEndsAt(tokens: readonly ClickHouseToken[], index: number): boolean {
  const token = tokens[index];
  return endsOperand(token) || (token?.kind === 'word' && INTERVAL_UNITS.includes(token.upper));
}

/**
 * True when the keyword at `index` can only be syntax there. ClickHouse accepts
 * most keywords as bare column names (`sum(end)`, `hour * 2`), so a keyword in
 * any other position may be a column. Errs towards false.
 */
function isKeywordSyntax(tokens: readonly ClickHouseToken[], index: number, fromCall: boolean): boolean {
  const upper = (tokens[index] as { upper: string }).upper;
  const previous = tokens[index - 1];
  const next = tokens[index + 1];
  if (LITERAL_KEYWORDS.has(upper)) return true;
  if (INFIX_KEYWORDS.has(upper) && operandEndsAt(tokens, index - 1)) return true;
  if (isWordToken(previous, 'NOT') && ['LIKE', 'ILIKE', 'BETWEEN'].includes(upper)) return operandEndsAt(tokens, index - 2);
  if (upper === 'NOT' && isWordToken(previous, 'IS')) return true;
  if (upper === 'WHEN') return isWordToken(previous, 'CASE');
  if (upper === 'CASE' && isWordToken(next, 'WHEN')) return true;
  if (INTERVAL_UNITS.includes(upper)) return fromCall && isWordToken(next, 'FROM'); // EXTRACT(DAY FROM …)
  if (['BOTH', 'LEADING', 'TRAILING'].includes(upper)) { // trim(BOTH ' ' FROM …)
    return isPunctToken(previous, '(') && isWordToken(tokens[index - 2], 'TRIM') && next !== undefined && next.kind !== 'punct';
  }
  // An opener is syntax only when an operand follows; otherwise it is a column.
  return OPERAND_OPENERS.has(upper) && next !== undefined && next.kind !== 'punct'
    && !(next.kind === 'word' && INFIX_KEYWORDS.has(next.upper));
}

/**
 * Check one field SQL expression. Never throws. Lexing follows RFC 0028; the
 * rules on top are RFC 0033's.
 */
export function analyzeProtocolFieldSql(
  sql: string,
  options: ProtocolFieldSqlAnalysisOptions = {},
): ProtocolFieldSqlAnalysis {
  if (sql.trim().length === 0) return refuse('empty');
  if (hasClickHouseControlCharacter(sql)) return refuse('invalid-character');
  // The TypeScript client substitutes `?` across the whole statement, literals
  // included, so a `?` in field SQL would shift which value binds the tenant predicate.
  if (sql.includes('?')) return refuse('placeholder', '?');
  const lexed = tokenizeClickHouseSql(sql);
  if (!Array.isArray(lexed)) return refuse(lexed.reason, 'detail' in lexed ? lexed.detail : undefined);
  const tokens = lexed;

  const lambdas = lambdaScopes(tokens);
  const dependencies = options.dependencies;
  const declared = new Set<string>();
  for (const dependency of dependencies ?? []) {
    declared.add(dependency);
    declared.add(dependency.slice(dependency.lastIndexOf('.') + 1));
  }
  const allowedQualifiers = options.qualifiers === undefined ? undefined : new Set(options.qualifiers);
  const columns: string[] = [];
  const qualifiers: string[] = [];
  const unqualified: string[] = [];
  const addUnqualified = (name: string) => {
    if (!unqualified.includes(name)) unqualified.push(name);
  };
  let keywordColumnAt: number | undefined;
  const frames: Frame[] = [{ fromCall: false, cast: false, type: false }];
  // Index of a token that names a type (after `::`), so it isn't read as a
  // column. Undefined until a `::` is seen: a numeric sentinel would match
  // `index - 1` for a `(` at index 0 and mark the whole expression as a type.
  let typeAt: number | undefined;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const frame = frames[frames.length - 1]!;
    if (token.kind === 'punct') {
      if (token.text === '(') {
        const previous = tokens[index - 1];
        const opener = previous?.kind === 'word' ? previous.upper : '';
        frames.push({
          fromCall: FROM_SYNTAX_FUNCTIONS.has(opener),
          cast: opener === 'CAST',
          type: frame.type || (typeAt !== undefined && typeAt === index - 1),
        });
      } else if (token.text === ')') {
        if (frames.length === 1) return refuse('unbalanced-parentheses');
        frames.pop();
      } else if (token.text === '::') {
        typeAt = index + 1;
      }
      continue;
    }
    if (!isNameToken(token)) continue;

    const next = tokens[index + 1];
    const call = isPunctToken(next, '(');
    // Checked for quoted names too: ClickHouse resolves `` `dictGet`(…) `` as dictGet.
    if (call) {
      const lower = token.text.toLowerCase();
      // `x IN (…)` is the operator; `in(x, t)` is the function form and can name a table.
      const previous = tokens[index - 1];
      const operator = token.kind === 'word' && token.upper === 'IN'
        && (endsOperand(previous) || isWordToken(previous, 'NOT') || isWordToken(previous, 'GLOBAL'));
      if (!operator && (isOutOfBandFunction(token.text) || ROW_ESCAPING_FUNCTIONS.has(lower)
        || BLOCK_ROW_FUNCTIONS.has(lower))) {
        return refuse('forbidden-function', token.text);
      }
    }
    if (token.kind === 'word') {
      const upper = token.upper;
      if (FORBIDDEN_WORDS.has(upper)) {
        const allowed = (upper === 'FROM' && frame.fromCall) || (upper === 'FORMAT' && call);
        if (!allowed) return refuse('forbidden-keyword', upper);
      }
      if (upper === 'IN') {
        // The right side of IN is a parenthesized list of literals. A name there,
        // even in parentheses, can be read as a table.
        if (!isPunctToken(next, '(')) return refuse('table-reference', 'IN');
        let start = index + 1;
        while (isPunctToken(tokens[start], '(')) start += 1;
        const first = tokens[start];
        // A query keyword there (`IN (SELECT …)`) is refused as a keyword, below.
        if (isNameToken(first) && !(first.kind === 'word'
          && (['NULL', 'TRUE', 'FALSE'].includes(first.upper) || FORBIDDEN_WORDS.has(first.upper)))) {
          return refuse('table-reference', first.text);
        }
        continue;
      }
      if (upper === 'AS') {
        if (!frame.cast) return refuse('alias', 'AS');
        frame.type = true;
        continue;
      }
    }

    if (frame.type || typeAt === index) continue;
    // A typed literal prefix: `DATE '2026-01-01'`.
    if (token.kind === 'word' && LITERAL_PREFIXES.has(token.upper) && next?.kind === 'string') continue;

    // A name right after an operand is an implicit alias (`'x' tenant_id`).
    const previous = tokens[index - 1];
    const keyword = token.kind === 'word' && EXPRESSION_KEYWORDS.has(token.upper);
    if (!isPunctToken(previous, '.') && endsOperand(previous)
      && !(token.kind === 'word' && INFIX_KEYWORDS.has(token.upper))) {
      return refuse('alias', token.text);
    }

    // Read a reference chain: name ('.' name)*. A trailing `.1` is tuple access.
    const chain = [token.text];
    let end = index + 1;
    while (isPunctToken(tokens[end], '.') && isNameToken(tokens[end + 1])) {
      chain.push((tokens[end + 1] as { text: string }).text);
      end += 2;
    }
    // `t.*` reads every column; only `.1`-style tuple access may follow a name.
    if (isPunctToken(tokens[end], '.') && tokens[end + 1]?.kind !== 'number') {
      return refuse('undeclared-column', `${chain.join('.')}.*`);
    }
    if (call && chain.length === 1) continue; // a function name
    if (isPunctToken(tokens[end], '(')) return refuse('forbidden-function', chain.join('.'));
    const at = index;
    index = end - 1;
    if (inLambdaScope(lambdas, chain[0]!, at)) continue; // a lambda parameter, or tuple access on one
    if (chain.length === 1 && keyword && !declared.has(token.text)) {
      // The word after a keyword read as a column (`interval NOT IN …`) is its operator.
      if (keywordColumnAt !== at - 1 && !isKeywordSyntax(tokens, at, frame.fromCall)) {
        addUnqualified(token.text);
        keywordColumnAt = at;
      }
      continue;
    }
    if (chain.length === 1) addUnqualified(chain[0]!);
    if (chain.length > 1) {
      const qualifier = chain.slice(0, -1).join('.');
      if (allowedQualifiers !== undefined && !allowedQualifiers.has(qualifier)) {
        return refuse('foreign-qualifier', qualifier);
      }
      if (!qualifiers.includes(qualifier)) qualifiers.push(qualifier);
    }
    const column = chain[chain.length - 1]!;
    if (dependencies !== undefined && !declared.has(column) && !declared.has(chain.join('.'))) {
      return refuse('undeclared-column', chain.join('.'));
    }
    if (!columns.includes(column)) columns.push(column);
  }
  if (frames.length !== 1) return refuse('unbalanced-parentheses');
  return Object.freeze({
    ok: true,
    columns: Object.freeze(columns),
    qualifiers: Object.freeze(qualifiers),
    unqualified: Object.freeze(unqualified),
  });
}

/**
 * The qualifiers that name a dataset's own source in field SQL: for a table
 * `db.t`, `db.t` and `t`; for an RFC 0028 SQL source, its alias.
 */
export function protocolFieldSqlQualifiers(source: string | { readonly alias: string }): readonly string[] {
  if (typeof source !== 'string') return Object.freeze([source.alias]);
  const dot = source.indexOf('.');
  return Object.freeze(dot < 0 ? [source] : [source, source.slice(dot + 1)]);
}
