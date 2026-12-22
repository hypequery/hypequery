import { DeploymentIntakeError, type DeploymentSubmissionStore } from "@hypequery/deployment";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";

/**
 * Field SQL can't read outside its row.
 *
 * The tenant predicate, an embed's enforced filters and a permission set's
 * hidden columns all scope the dataset's outer read: `FROM <source> WHERE
 * tenant_id = ?`. Author SQL is emitted verbatim inside that read, so a
 * dimension or measure whose SQL runs its own query (`SELECT … FROM orders`),
 * tests membership in a table (`x IN orders`) or looks a value up in a
 * dictionary or join table reads every tenant's rows. A tenant-scoped SQL
 * source (RFC 0028) leaks the same way when it nests a query, or aggregates
 * or windows across rows without the tenant key.
 *
 * Core will refuse these when a dataset is defined and when a contract is
 * validated; until the app runs that release, code-deploy intake and activation
 * refuse them here. App-authored drafts can't hold field SQL at all (gate 2).
 */

export type FieldSqlIssue = { readonly path: string; readonly message: string };

/**
 * The SQL with string literals blanked, quoted identifiers replaced by a
 * placeholder identifier and comments removed, so keywords are only matched
 * where ClickHouse would read them as keywords. It reads literals and comments
 * as ClickHouse's lexer does: heredocs (`$$…$$`, `$tag$…$tag$`) are strings,
 * and block comments nest. Reading either differently would let a quote or a
 * comment marker hide code from this check that ClickHouse still runs.
 */
/** A heredoc's opening tag: `$$`, or `$tag$`. */
const HEREDOC = /^\$[A-Za-z0-9_]*\$/;
/** A bare word as ClickHouse reads one: `$` is a word character inside it. */
const BARE_WORD = /^[A-Za-z0-9_][A-Za-z0-9_$]*/;

export function sqlCode(sql: string): string {
  return scanSql(sql).code;
}

type ScannedSql = {
  /** As `sqlCode` describes. */
  readonly code: string;
  /** Whether the SQL holds a comment of any kind. */
  readonly comment: boolean;
  /** Whether a string, quoted name, heredoc or block comment never closes. */
  readonly unterminated: boolean;
  /** Whether a `$` appears outside a quoted string or name. */
  readonly dollar: boolean;
  /** Each quoted name, and whether a `.` qualifies it (`o.\`user\``). */
  readonly quotedNames: readonly { readonly name: string; readonly qualified: boolean }[];
  /**
   * Whether a character other than printable ASCII, tab or newline appears
   * outside a '…' string or heredoc. ClickHouse reads ‘…’ as a string, “…” as a
   * quoted name and U+200B and others as whitespace; this scanner doesn't, so
   * no field may use them.
   */
  readonly nonAscii: boolean;
};

/** Printable ASCII, tab, newline and carriage return. */
const PLAIN = /^[\x20-\x7E\t\n\r]$/;
/**
 * What a backtick-quoted name may hold: printable ASCII (a space included, as
 * in `order date`), and Unicode letters, marks and digits (`año`, `名前`). No
 * tab, newline or other control character, Unicode space or Unicode quote,
 * which ClickHouse may read differently from this scanner.
 */
const NAME_CHARACTER = /^[\x20-\x7E\p{L}\p{M}\p{N}]$/u;

function scanSql(sql: string): ScannedSql {
  let out = "";
  let i = 0;
  let comment = false;
  let unterminated = false;
  let dollar = false;
  let nonAscii = false;
  const quotedNames: { name: string; qualified: boolean }[] = [];
  const skipQuoted = (quote: string) => {
    const start = i + 1;
    i += 1;
    while (i < sql.length) {
      // Whole code points, so a letter outside the BMP (𝓍) is one character.
      const character = String.fromCodePoint(sql.codePointAt(i)!);
      if (quote === "`" && character !== "`" && !NAME_CHARACTER.test(character)) nonAscii = true;
      if (quote === '"' && !PLAIN.test(character)) nonAscii = true;
      if (sql[i] === "\\") {
        i += 2;
        continue;
      }
      if (sql[i] === quote) {
        if (sql[i + 1] === quote) {
          i += 2;
          continue;
        }
        if (quote !== "'")
          quotedNames.push({ name: sql.slice(start, i), qualified: out.trimEnd().endsWith(".") });
        i += 1;
        return;
      }
      i += character.length;
    }
    unterminated = true;
  };
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === "'") {
      skipQuoted("'");
      out += " '' ";
    } else if (c === "`" || c === '"') {
      skipQuoted(c);
      out += " quoted_identifier ";
    } else if (
      (c === "-" && sql[i + 1] === "-") ||
      (c === "/" && sql[i + 1] === "/") ||
      c === "#"
    ) {
      // ClickHouse's line comments: `--`, `#` and `//`.
      comment = true;
      while (i < sql.length && sql[i] !== "\n") i += 1;
      out += " ";
    } else if (c === "/" && sql[i + 1] === "*") {
      // ClickHouse nests block comments: /* a /* b */ c */ is one comment.
      comment = true;
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (sql[i] === "*" && sql[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else i += 1;
      }
      if (depth > 0) unterminated = true;
      out += " ";
    } else if (BARE_WORD.test(sql.slice(i))) {
      // A whole bare word, so a `$` inside one (`a$$`) never opens a heredoc:
      // ClickHouse reads `a$$` as one name.
      const word = BARE_WORD.exec(sql.slice(i))![0];
      if (word.includes("$")) dollar = true;
      out += word;
      i += word.length;
    } else if (c === "$" && HEREDOC.test(sql.slice(i))) {
      // A heredoc string: $$…$$ or $tag$…$tag$, which may hold quotes.
      dollar = true;
      const tag = HEREDOC.exec(sql.slice(i))![0];
      const end = sql.indexOf(tag, i + tag.length);
      if (end < 0) unterminated = true;
      i = end < 0 ? sql.length : end + tag.length;
      out += " '' ";
    } else {
      if (c === "$") dollar = true;
      if (!PLAIN.test(c)) nonAscii = true;
      out += c;
      i += 1;
    }
  }
  return { code: out, comment, unterminated, dollar, nonAscii, quotedNames };
}

/**
 * Why author SQL could change the query around it, if it could (security
 * assessment 2026-12). It is emitted verbatim, and values are substituted
 * for `?` before ClickHouse reads the query, so:
 *
 * - a comment cuts off everything after it, the tenant predicate included;
 * - a `?` takes a value meant for a later placeholder, such as the tenant;
 * - an unterminated literal or an unbalanced bracket swallows or closes what
 *   follows;
 * - a `$` outside a quoted string is where ClickHouse's reading of heredocs
 *   and names can differ from this scanner's, so no field may rely on it.
 */
function structuralEscapeOf(scanned: ScannedSql): string | null {
  if (scanned.nonAscii)
    return "has a character ClickHouse may read differently (a Unicode quote or space, or a quoted name holding more than letters and digits)";
  if (scanned.comment) return "contains a comment, which can hide the rest of the query";
  if (scanned.unterminated) return "has an unterminated string, quoted name or comment";
  if (scanned.code.includes("?"))
    return "uses ?, which the query builder reads as a value placeholder";
  if (!bracketsBalance(scanned.code)) return "has unbalanced brackets";
  if (scanned.dollar) return "uses $ outside a quoted string; quote text with '…'";
  if (scanned.code.includes(";")) return "has a ; outside a string, which ends the statement";
  if (/quoted_identifier\s*\(/.test(scanned.code))
    return "calls a function by a quoted name; write the function's name unquoted";
  return null;
}

function bracketsBalance(code: string): boolean {
  const open: string[] = [];
  const pairs: Record<string, string> = { ")": "(", "]": "[" };
  for (const c of code) {
    if (c === "(" || c === "[") open.push(c);
    else if (c === ")" || c === "]") {
      if (open.pop() !== pairs[c]) return false;
    }
  }
  return open.length === 0;
}

/** A query of its own: without `SELECT`, nothing in an expression reads a table. */
const QUERY = /\bSELECT\b/i;
/** The function forms, which take a table as their second argument. */
const IN_FUNCTION =
  /\b(?:global(?:not)?(?:null)?in(?:ignoreset)?|(?:not)?nullin(?:ignoreset)?|notin(?:ignoreset)?|inignoreset)\s*\(/i;
/** Every `IN`: the operator (`x IN …`, `x NOT IN …`, `x GLOBAL IN …`) or `in(…)`. */
const IN_WORD = /\bIN\b/gi;
/** Clauses of a query, which no expression holds (`format(…)` is a function). */
const CLAUSE =
  /\b(WHERE|PREWHERE|GROUP\s+BY|HAVING|LIMIT|UNION|SETTINGS|JOIN|QUALIFY|INTO\s+OUTFILE|FORMAT(?!\s*\())\b/i;
/** Lookups in a dictionary or a Join-engine table. */
const LOOKUP = /\b(dict\w*|joinGet\w*)\s*\(/i;

/** A name ClickHouse could read as a table: bare, qualified or quoted, with a letter in it. */
const NAME_PART = "(?:quoted_identifier|[A-Za-z0-9_]*[A-Za-z_][A-Za-z0-9_]*)";
const ONE_NAME = new RegExp(`^${NAME_PART}(?:\\s*\\.\\s*${NAME_PART})?$`, "i");
/** A number literal, digit-grouped (`1_000`) or not. */
const NUMBER = /^(?:0x[0-9a-f_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:e[-+]?\d+)?)$/i;
const KEYWORD_LITERAL = /^(?:NULL|TRUE|FALSE)$/i;
/** Words after which `in(` is a function call, not the operator. */
const NOT_AN_OPERAND = /\b(?:AND|OR|NOT|WHEN|THEN|ELSE|CASE|IS|LIKE|BETWEEN)$/i;

/** Whether `in(` at `index` is called as a function: nothing it could test precedes it. */
function calledAsFunction(code: string, index: number): boolean {
  let before = code.slice(0, index).trimEnd();
  // `x NOT IN (…)` and `x GLOBAL IN (…)` are the operator: look past those words.
  const words = /(?:\b(?:NOT|GLOBAL)\s*)+$/i.exec(before);
  if (words) before = before.slice(0, words.index).trimEnd();
  if (!before || !/[A-Za-z0-9_)\]']$/.test(before)) return true;
  return NOT_AN_OPERAND.test(before);
}

/**
 * Whether `text`, an operand after IN, comes down to one name once the signs,
 * brackets and aliases around it are taken off. ClickHouse reads such an
 * operand as a table: `t`, `+t`, `(t)`, `+(t)`, `((t) AS x)` (checked in
 * ClickHouse 26.6). A number is not a name.
 */
function reducesToName(text: string): boolean {
  let operand = text.trim();
  for (;;) {
    const before = operand;
    operand = operand
      .replace(/^[+-]\s*/, "")
      .replace(/\s+AS\s+\w+$/i, "")
      .trim();
    if (operand.startsWith("(") && wrapsWhole(operand)) operand = operand.slice(1, -1).trim();
    if (operand === before) break;
  }
  return !NUMBER.test(operand) && !KEYWORD_LITERAL.test(operand) && ONE_NAME.test(operand);
}

/** The text inside the bracket that opens `text`, and what follows it. */
function bracketed(text: string): { inside: string; after: string } | null {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "(" || text[i] === "[") depth += 1;
    else if (text[i] === ")" || text[i] === "]") depth -= 1;
    if (depth === 0) return { inside: text.slice(1, i), after: text.slice(i + 1) };
  }
  return null;
}

/**
 * Whether the operand after an IN operator is a shape ClickHouse can't read
 * as a table: `[…]`, `tuple(…)`, `array(…)`, a bracketed list of two or more
 * items (a tuple, whose names are columns), or one bracketed item that is
 * not a name, or a bare string or number. Everything else, `t`, `+t` or `(t)`,
 * is refused.
 */
function operandIsList(rest: string): boolean {
  const operand = rest.trimStart();
  if (operand.startsWith("[")) return true;
  // A bare literal: `IN 'alice'`, `IN 5`, `IN -1_000`.
  if (operand.startsWith("''")) return true;
  const token = /^[+-]?\s*([A-Za-z0-9_.]+)/.exec(operand);
  if (token && (NUMBER.test(token[1]!) || KEYWORD_LITERAL.test(token[1]!))) return true;
  if (/^(?:tuple|array)\s*\(/i.test(operand)) return true;
  if (!operand.startsWith("(")) return false;
  const list = bracketed(operand);
  if (!list) return false;
  const items = topLevelItems(list.inside);
  if (items.length >= 2) return true;
  return !reducesToName(items[0] ?? "") && !reducesToName(`(${list.inside})${list.after}`);
}

const TABLE_MEMBERSHIP = "tests membership in a table (IN <table>)";

/**
 * Why an IN can read a table, if one can. `in(…)` called as a function takes
 * a table as its second argument. ClickHouse also reads `in(x, t)` after any
 * word (`DISTINCT`, `INTERVAL`, `MOD`, `FROM`) as the function, so two items
 * whose second is a name are refused whatever precedes them. Otherwise the
 * operator's operand is allowed only in the shapes `operandIsList` names.
 */
function inReadsTable(code: string): string | null {
  for (const match of code.matchAll(IN_WORD)) {
    const index = match.index!;
    const rest = code.slice(index + match[0].length);
    if (/^\s*\(/.test(rest)) {
      if (calledAsFunction(code, index)) return TABLE_MEMBERSHIP;
      const items = topLevelItems(bracketed(rest.trimStart())?.inside ?? "");
      if (items.length === 2 && reducesToName(items[1]!))
        return "tests membership in a table (in(x, t)); write a list as x IN [a, b] or x IN tuple(a, b)";
    }
    if (!operandIsList(rest)) return TABLE_MEMBERSHIP;
  }
  return null;
}

/** Whether the first bracket of `text` closes at its last character. */
function wrapsWhole(text: string): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") depth -= 1;
    if (depth === 0) return i === text.length - 1;
  }
  return false;
}

/**
 * Why IN can read a table here, if it can. `position(needle IN haystack)` is
 * refused with its own message: telling it apart from a membership test inside
 * position()'s brackets (`position(CASE WHEN 7 IN t …)`) is not worth the risk.
 */
function tableMembership(code: string): string | null {
  for (const match of code.matchAll(/\bposition\s*\(/gi)) {
    const inside = bracketed(code.slice(match.index! + match[0].length - 1))?.inside ?? "";
    if (/\bIN\b/i.test(inside))
      return "uses IN inside position(); write position(haystack, needle)";
  }
  if (IN_FUNCTION.test(code)) return TABLE_MEMBERSHIP;
  return inReadsTable(code);
}

/**
 * Functions that read outside the row or the query: the server, the session
 * and its settings, other rows of the block (`neighbor`, `running…`), files,
 * and table functions called as scalars. Matched as calls, so a column named
 * `file` or `url` is kept. From ClickHouse's own function list (26.6).
 */
/** Table functions, which read other tables, files and hosts: not in field SQL. */
const TABLE_FUNCTIONS = [
  "url",
  "remote",
  "remoteSecure",
  "s3",
  "s3Cluster",
  "gcs",
  "azureBlobStorage",
  "file",
  "fileCluster",
  "hdfs",
  "mysql",
  "postgresql",
  "jdbc",
  "odbc",
  "sqlite",
  "mongodb",
  "redis",
  "executable",
  "cluster",
  "clusterAllReplicas",
  "merge",
  "generateRandom",
  "iceberg",
  "deltaLake",
  "hudi",
  "input",
  "view",
  "viewIfPermitted",
];
/** The server, the session and its settings, other rows of the block, and AI calls. */
const SESSION_AND_ROWS = [
  // The server, the session and its settings.
  "hasColumnInTable",
  "getSetting",
  "getSettingOrDefault",
  "getServerSetting",
  "getMergeTreeSetting",
  "getMacro",
  "getClientHTTPHeader",
  "getOSKernelVersion",
  "getServerPort",
  "getMaxTableNameLengthForDatabase",
  "currentUser",
  "current_user",
  "currentDatabase",
  "current_database",
  "currentSchemas",
  "current_schemas",
  "currentRoles",
  "enabledRoles",
  "defaultRoles",
  "currentProfiles",
  "enabledProfiles",
  "defaultProfiles",
  "currentQueryID",
  "current_query_id",
  "queryID",
  "initialQueryID",
  "initial_query_id",
  "initialQueryStartTime",
  "initial_query_start_time",
  "hostName",
  "hostname",
  "fullHostName",
  "FQDN",
  "serverUUID",
  "uptime",
  "version",
  "buildId",
  "displayName",
  "tcpPort",
  "shardNum",
  "shardCount",
  "transactionID",
  "transactionLatestSnapshot",
  "transactionOldestSnapshot",
  "zookeeperSessionUptime",
  "globalVariable",
  "filesystemAvailable",
  "filesystemCapacity",
  "filesystemUnreserved",
  "catboostEvaluate",
  "logTrace",
  "sleep",
  "sleepEachRow",
  "user",
  "session_user",
  "database",
  "schema",
  "query_id",
  "revision",
  "connectionId",
  "connection_id",
  "authenticatedUser",
  "authUser",
  "serverTimezone",
  "serverTimeZone",
  "showCertificate",
  "generateSerialID",
  "aiGenerate",
  "aiClassify",
  "aiExtract",
  "aiTranslate",
  "aiEmbed",
  // Other rows of the block.
  "neighbor",
  "runningAccumulate",
  "runningDifference",
  "runningDifferenceStartingWithFirstValue",
  "runningConcurrency",
  "rowNumberInAllBlocks",
  "rowNumberInBlock",
  "blockNumber",
  "blockSize",
  "blockSerializedSize",
];
const callOf = (names: readonly string[]) => new RegExp(`\\b(${names.join("|")})\\s*\\(`, "i");
/** Every call field SQL may not make. */
const OUTSIDE_THE_ROW = callOf([...TABLE_FUNCTIONS, ...SESSION_AND_ROWS]);
/**
 * What a tenant-scoped SQL source may not call. It may read through a table
 * function (`FROM cluster(…)`): the tenant filter applies to what it returns.
 */
const OUTSIDE_THE_SOURCE = callOf(SESSION_AND_ROWS);
/** `COLUMNS(…) APPLY f` calls `f` on every column it names (`APPLY file` reads a file). */
const APPLY = /\bAPPLY\b/i;

/**
 * Session names ClickHouse evaluates without brackets when the source has no
 * column of that name: in field SQL they must be declared columns.
 */
const SESSION_NAMES = [
  "currentUser",
  "current_user",
  "currentDatabase",
  "current_database",
  "user",
  "session_user",
  "database",
  "schema",
];
const SESSION_NAME = new RegExp(`(?<![.\\w])(${SESSION_NAMES.join("|")})\\b(?!\\s*\\()`, "gi");
const SESSION_NAME_SET = new Set(SESSION_NAMES.map((name) => name.toLowerCase()));

function sessionName(scanned: ScannedSql, columns: ReadonlySet<string>): string | null {
  const known = (name: string) => columns.has(name.toLowerCase());
  for (const match of scanned.code.matchAll(SESSION_NAME)) if (!known(match[1]!)) return match[1]!;
  for (const quoted of scanned.quotedNames)
    if (!quoted.qualified && SESSION_NAME_SET.has(quoted.name.toLowerCase()) && !known(quoted.name))
      return quoted.name;
  return null;
}

function outsideTheRow(code: string, calls = OUTSIDE_THE_ROW): string | null {
  if (APPLY.test(code)) return "uses APPLY, which calls a function on every column it names";
  const call = calls.exec(code);
  return call ? `calls ${call[1]}(), which reads outside its row or the query` : null;
}

/** What in field SQL reads rows outside the one it's computed on, if anything. */
export function rowEscapeOf(
  sql: string,
  /** The dataset's declared columns, lower-cased: they may share a session name. */
  columns: ReadonlySet<string> = new Set(),
): string | null {
  const scanned = scanSql(sql);
  const { code } = scanned;
  if (QUERY.test(code)) return "runs a query of its own (SELECT)";
  const structural = structuralEscapeOf(scanned);
  if (structural) return structural;
  const clause = CLAUSE.exec(code);
  if (clause)
    return `contains a query clause (${clause[1]!.replace(/\s+/g, " ").toUpperCase()}); a column with that name must be quoted with backticks`;
  const membership = tableMembership(code);
  if (membership) return membership;
  const lookup = LOOKUP.exec(code);
  if (lookup) return `looks values up in another table (${lookup[1]})`;
  const outside = outsideTheRow(code);
  if (outside) return outside;
  const session = sessionName(scanned, columns);
  return session
    ? `uses ${session}, which ClickHouse reads as the session's value unless it is a column the dataset declares`
    : null;
}

const NESTED_QUERY = /\(\s*(SELECT|WITH)\b/i;
const WINDOW = /\bOVER\b/i;
const SUBTOTALS = /\b(?:ROLLUP|CUBE|GROUPING\s+SETS|TOTALS)\b/i;

/** The comma-separated items of a clause, not splitting inside brackets. */
function topLevelItems(clause: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let current = "";
  for (const c of clause) {
    if (c === "(" || c === "[") depth += 1;
    else if (c === ")" || c === "]") depth -= 1;
    if (c === "," && depth === 0) {
      items.push(current.trim());
      current = "";
    } else current += c;
  }
  items.push(current.trim());
  return items;
}
const GROUPING =
  /\bGROUP\s+BY\b([\s\S]*?)(?=\bHAVING\b|\bORDER\s+BY\b|\bLIMIT\b|\bUNION\b|\bSETTINGS\b|\bWINDOW\b|$)/gi;
const AGGREGATE =
  /\b(sum|count|avg|min|max|any|anyLast|anyHeavy|argMin|argMax|uniq|uniqExact|uniqCombined|uniqCombined64|uniqHLL12|uniqTheta|groupArray|groupUniqArray|groupBitmap|groupBitAnd|groupBitOr|groupBitXor|quantile|quantiles|quantileExact|quantileTDigest|quantileTiming|median|medianExact|topK|stddevPop|stddevSamp|varPop|varSamp|covarPop|covarSamp|corr|sumMap|minMap|maxMap|entropy|first_value|last_value)(If|Array|Distinct|OrNull|OrDefault|State|Merge|MergeState|Resample|ForEach|Map|SimpleState)*\s*\(/i;

/**
 * Why a tenant-scoped SQL source could compute a row from other tenants'
 * rows, if it could. Its rows are filtered on the tenant column after the
 * source runs, so a row must come from one tenant's rows alone: no nested
 * query, no window, and grouping only together with the tenant column.
 */
export function tenantSourceEscapeOf(sql: string, tenantColumn: string): string | null {
  const scanned = scanSql(sql);
  const structural = structuralEscapeOf(scanned);
  if (structural) return structural;
  const { code } = scanned;
  if (NESTED_QUERY.test(code)) return "nests a query, which the tenant filter doesn't reach";
  if (WINDOW.test(code)) return "uses a window function (OVER), which reads across tenants";
  const membership = tableMembership(code);
  if (membership) return membership;
  const lookup = LOOKUP.exec(code);
  if (lookup) return `looks values up in another table (${lookup[1]})`;
  const outside = outsideTheRow(code, OUTSIDE_THE_SOURCE);
  if (outside) return outside;
  if (SUBTOTALS.test(code))
    return "adds subtotal rows (ROLLUP, CUBE, GROUPING SETS or TOTALS), which span tenants";
  // The tenant column must be a grouping key of its own: `tenant_id = tenant_id`
  // or `lower(tenant_id)` names it while grouping every tenant together.
  const column = tenantColumn.replace(/[^A-Za-z0-9_]/g, "");
  const key = new RegExp(`^(?:[A-Za-z_][A-Za-z0-9_]*\\s*\\.\\s*)?${column}$`, "i");
  const groupings = [...code.matchAll(GROUPING)].map((match) => match[1] ?? "");
  if (groupings.some((clause) => !topLevelItems(clause).some((item) => key.test(item))))
    return `groups rows without the tenant column "${tenantColumn}" as a key of its own`;
  if (!groupings.length && AGGREGATE.test(code))
    return `aggregates rows without grouping by the tenant column "${tenantColumn}"`;
  return null;
}

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];

/** The source column a tenant-scoped dataset filters on: its tenant field's column. */
function tenantColumnOf(dataset: Dataset, field: string): string {
  const dimension = dataset.dimensions.find((item) => String(item.name) === field);
  return dimension?.source.kind === "column" ? String(dimension.source.column) : field;
}

/** The source columns a dataset names: column dimensions and every SQL field's dependencies. */
function declaredColumns(dataset: Dataset): ReadonlySet<string> {
  const columns = new Set<string>();
  const add = (name: unknown) => {
    if (typeof name === "string") columns.add(name.toLowerCase());
  };
  for (const dimension of dataset.dimensions) {
    if (dimension.source.kind === "column") add(String(dimension.source.column));
    if (dimension.source.kind === "sql-expression") dimension.source.dependencies?.forEach(add);
  }
  for (const measure of dataset.measures) {
    const sql = "sql" in measure ? measure.sql : undefined;
    (sql as { dependencies?: readonly unknown[] } | undefined)?.dependencies?.forEach(add);
  }
  return columns;
}

/** Every field SQL in the contract that can read outside its row, with where it is. */
export function fieldSqlIssues(contract: ProtocolDeploymentContractAnyVersion): FieldSqlIssue[] {
  const issues: FieldSqlIssue[] = [];
  for (const dataset of contract.datasets) {
    const at = `dataset "${String(dataset.name)}"`;
    const columns = declaredColumns(dataset);
    for (const dimension of dataset.dimensions) {
      if (dimension.source.kind !== "sql-expression") continue;
      const escape = rowEscapeOf(dimension.source.sql, columns);
      if (escape)
        issues.push({
          path: `${at}, dimension "${String(dimension.name)}"`,
          message: `its SQL ${escape}`,
        });
    }
    for (const measure of dataset.measures) {
      const sql = "sql" in measure ? measure.sql : undefined;
      if (!sql) continue;
      const escape = rowEscapeOf(sql.sql, columns);
      if (escape)
        issues.push({
          path: `${at}, measure "${String(measure.name)}"`,
          message: `its SQL ${escape}`,
        });
    }
    if (typeof dataset.source !== "string" && dataset.tenant.kind === "required") {
      const escape = tenantSourceEscapeOf(
        dataset.source.sql,
        tenantColumnOf(dataset, String(dataset.tenant.field)),
      );
      if (escape)
        issues.push({
          path: `${at}, SQL source`,
          message: `it is tenant-scoped, but its SQL ${escape}`,
        });
    }
  }
  return issues;
}

/** One message for a refused deployment: each field, and what to do instead. */
export function fieldSqlRefusal(issues: readonly FieldSqlIssue[]): string {
  const listed = issues
    .slice(0, 5)
    .map((issue) => `${issue.path}: ${issue.message}`)
    .join("; ");
  const more = issues.length > 5 ? `; and ${issues.length - 5} more` : "";
  return (
    `Field SQL can only read the row it's computed on, so tenant scoping and access rules apply to it. ` +
    `${listed}${more}. Read other rows through a relationship, a total or nested calculation, ` +
    `or a SQL source that keeps the tenant column.`
  );
}

/**
 * Refuses, before anything is stored, a contract whose field SQL reads outside
 * its row: the CLI gets a 400 naming each field.
 */
export function withFieldSqlGuard<Principal>(
  store: DeploymentSubmissionStore<Principal>,
): DeploymentSubmissionStore<Principal> {
  return {
    accept(submission) {
      const issues = fieldSqlIssues(submission.bundle.contract);
      if (issues.length)
        throw new DeploymentIntakeError("HQ_INTAKE_BAD_REQUEST", fieldSqlRefusal(issues));
      return store.accept(submission);
    },
  };
}
