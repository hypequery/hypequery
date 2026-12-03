/**
 * A lexer with ClickHouse's literal rules, shared by the RFC 0028 SQL-source
 * checker and the RFC 0033 field-SQL checker. It is not a parser: it only
 * splits text into words, quoted identifiers, literals and punctuation, and
 * refuses anything that would let it disagree with the server about where a
 * literal, comment or statement ends.
 */

export type ClickHouseToken =
  | { readonly kind: 'word'; readonly text: string; readonly upper: string }
  | { readonly kind: 'quoted'; readonly text: string }
  | { readonly kind: 'string' }
  | { readonly kind: 'number' }
  /** One character, or the two-character `->` and `::`. */
  | { readonly kind: 'punct'; readonly text: string };

/** Why the lexer refused the text. Both checkers report these under their own names. */
export type ClickHouseLexRefusal =
  | { readonly reason: 'unterminated-literal' }
  | { readonly reason: 'comment' }
  | { readonly reason: 'multiple-statements' }
  | { readonly reason: 'placeholder'; readonly detail: string }
  | { readonly reason: 'invalid-character' };

const isWordStart = (char: string | undefined) => char !== undefined && /[A-Za-z_]/.test(char);
export const isClickHouseWordPart = (char: string | undefined) => char !== undefined && /[A-Za-z0-9_]/.test(char);
const isDigit = (char: string | undefined) => char !== undefined && /[0-9]/.test(char);

/** Reads a quoted span starting at `start`; undefined when it is unterminated. */
function readQuoted(sql: string, start: number, quote: string): { end: number; text: string } | undefined {
  let text = '';
  for (let index = start + 1; index < sql.length; index += 1) {
    const char = sql[index]!;
    if (char === '\\') {
      if (index + 1 >= sql.length) return undefined;
      text += sql[index + 1];
      index += 1;
      continue;
    }
    if (char === quote) {
      if (sql[index + 1] === quote) {
        text += quote;
        index += 1;
        continue;
      }
      return { end: index + 1, text };
    }
    text += char;
  }
  return undefined;
}

/**
 * Reads a numeric literal; undefined when a word character follows it. Like
 * ClickHouse, `1FROM` and `1.x` are malformed rather than a number followed by
 * a word, so a keyword can never hide inside a number token. After a `.` only
 * digits are read, so `t.1.2` is tuple access, as on the server.
 */
function readNumber(sql: string, start: number, afterDot: boolean): number | undefined {
  let end = start;
  if (!afterDot && sql[start] === '0' && /[xXbB]/.test(sql[start + 1] ?? '')) {
    end = start + 2;
    while (/[0-9A-Fa-f_]/.test(sql[end] ?? '')) end += 1;
  } else {
    while (isDigit(sql[end]) || sql[end] === '_') end += 1;
    if (!afterDot && sql[end] === '.') {
      end += 1;
      while (isDigit(sql[end]) || sql[end] === '_') end += 1;
    }
    if (!afterDot && /[eE]/.test(sql[end] ?? '')) {
      let exponent = end + 1;
      if (sql[exponent] === '+' || sql[exponent] === '-') exponent += 1;
      if (isDigit(sql[exponent])) {
        end = exponent;
        while (isDigit(sql[end])) end += 1;
      }
    }
  }
  return isClickHouseWordPart(sql[end]) ? undefined : end;
}

/**
 * Split SQL into tokens. Refuses an unterminated literal, a comment (`--`,
 * `#`, `/*`), `;`, the parameter and heredoc markers `{`, `}` and `$`, a
 * malformed number, and anything outside printable ASCII that isn't inside a
 * literal or quoted identifier.
 */
export function tokenizeClickHouseSql(sql: string): ClickHouseToken[] | ClickHouseLexRefusal {
  const tokens: ClickHouseToken[] = [];
  let index = 0;
  while (index < sql.length) {
    const char = sql[index]!;
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') {
      index += 1;
      continue;
    }
    if (char === '\'' || char === '`' || char === '"') {
      const quoted = readQuoted(sql, index, char);
      if (!quoted) return { reason: 'unterminated-literal' };
      tokens.push(char === '\'' ? { kind: 'string' } : { kind: 'quoted', text: quoted.text });
      index = quoted.end;
      continue;
    }
    if ((char === '-' && sql[index + 1] === '-') || (char === '/' && sql[index + 1] === '*') || char === '#') {
      return { reason: 'comment' };
    }
    if (char === ';') return { reason: 'multiple-statements' };
    if (char === '{' || char === '}' || char === '$') return { reason: 'placeholder', detail: char };
    if (isWordStart(char)) {
      let end = index + 1;
      while (isClickHouseWordPart(sql[end])) end += 1;
      const text = sql.slice(index, end);
      tokens.push({ kind: 'word', text, upper: text.toUpperCase() });
      index = end;
      continue;
    }
    if (isDigit(char)) {
      const previous = tokens[tokens.length - 1];
      const end = readNumber(sql, index, previous?.kind === 'punct' && previous.text === '.');
      if (end === undefined) return { reason: 'invalid-character' };
      tokens.push({ kind: 'number' });
      index = end;
      continue;
    }
    const code = char.charCodeAt(0);
    if (code < 0x21 || code > 0x7e) return { reason: 'invalid-character' };
    const pair = sql.slice(index, index + 2);
    if (pair === '->' || pair === '::') {
      tokens.push({ kind: 'punct', text: pair });
      index += 2;
      continue;
    }
    tokens.push({ kind: 'punct', text: char });
    index += 1;
  }
  return tokens;
}

/** True when the text contains a control character outside tab, LF and CR. */
export function hasClickHouseControlCharacter(sql: string): boolean {
  for (const character of sql) {
    const code = character.codePointAt(0)!;
    if ((code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

export const isPunctToken = (token: ClickHouseToken | undefined, text: string) => (
  token?.kind === 'punct' && token.text === text
);
export const isNameToken = (
  token: ClickHouseToken | undefined,
): token is Extract<ClickHouseToken, { kind: 'word' | 'quoted' }> => token?.kind === 'word' || token?.kind === 'quoted';
export const isWordToken = (token: ClickHouseToken | undefined, upper: string) => (
  token?.kind === 'word' && token.upper === upper
);

/**
 * Functions that read an object named in a string, the filesystem or the
 * server's configuration, or that block. Lowercase; names starting with
 * `dict` (`dictGet`, `dictHas`, …) are refused as well.
 */
const OUT_OF_BAND_FUNCTIONS = new Set([
  'joinget', 'joingetornull', 'file', 'getsetting', 'getsettingordefault', 'getserversetting', 'getmacro',
  'hascolumnintable', 'catboostevaluate', 'sleep', 'sleepeachrow',
]);

export function isOutOfBandFunction(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.startsWith('dict') || OUT_OF_BAND_FUNCTIONS.has(lower);
}

/**
 * Functions whose value depends on other rows of the block the server is
 * processing. In a WHERE clause they see rows before any predicate removes
 * them. Lowercase.
 */
export const BLOCK_ROW_FUNCTIONS: ReadonlySet<string> = new Set([
  'neighbor', 'runningaccumulate', 'runningdifference', 'runningdifferencestartingwithfirstvalue',
]);

/**
 * The function forms of IN (`in(x, t)`, `notIn(x, t)`, …). Unlike the `IN`
 * operator, their second argument can name a table. Lowercase.
 */
export const IN_FUNCTIONS: ReadonlySet<string> = new Set([
  'in', 'notin', 'globalin', 'globalnotin', 'nullin', 'notnullin', 'globalnullin', 'globalnotnullin',
]);

/**
 * True for a name token that can't be a table: the literal words `NULL`,
 * `TRUE` and `FALSE` (a table with that name has to be quoted).
 */
export const isLiteralWordToken = (token: ClickHouseToken | undefined) => (
  token?.kind === 'word' && (token.upper === 'NULL' || token.upper === 'TRUE' || token.upper === 'FALSE')
);

/** Functions whose own syntax has FROM in their arguments. Uppercase. */
export const FROM_SYNTAX_FUNCTIONS: ReadonlySet<string> = new Set(['EXTRACT', 'SUBSTRING', 'SUBSTR', 'TRIM', 'OVERLAY']);
