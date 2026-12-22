/**
 * The simple shape of a materialized view that fills a table of aggregate
 * states, parsed from its `SELECT` on the server. Only this parsed shape is
 * kept, never the view's SQL, and it never reaches the assistant.
 *
 * Accepted: `SELECT <groups>, <fn>State(<column>) AS <state> FROM <source>
 * [WHERE <column> <op> <literal> AND …] GROUP BY <groups>`, with one source in
 * this database and each group a column or a time bucket of one. Anything
 * else (joins, subqueries, parametric states, expressions) is not parsed, so
 * its states stay without a source verifier.
 */
export type AggregateViewDefinition = {
  readonly source: string;
  /** Target column = `bucket(sourceColumn)`, or the source column itself. */
  readonly groups: readonly { column: string; sourceColumn: string; bucket?: string }[];
  /** Target column = `<fn>State(argument)`; `countState()` has no argument. */
  readonly states: readonly { column: string; fn: string; argument?: string }[];
  /** Conditions on source rows; `literal` is a validated SQL literal, or absent for IS NOT NULL. */
  readonly where: readonly { column: string; operator: string; literal?: string }[];
};

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** State functions whose merge equals the plain function over the source rows. */
export const VERIFIABLE_STATES = new Set([
  "uniq",
  "uniqExact",
  "uniqCombined",
  "uniqCombined64",
  "uniqHLL12",
  "count",
  "sum",
  "min",
  "max",
]);

const BUCKETS = new Set([
  "toDate",
  "toStartOfDay",
  "toStartOfHour",
  "toStartOfMinute",
  "toStartOfFifteenMinutes",
  "toStartOfMonth",
  "toStartOfQuarter",
  "toStartOfYear",
  "toMonday",
  "toYYYYMM",
  "toYYYYMMDD",
]);

const OPERATORS = new Set(["=", "!=", "<>", ">", ">=", "<", "<="]);
const LITERAL = /^(?:'(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?)$/;

/** Splits on `separator` outside parentheses and quotes. */
function split(text: string, separator: string): string[] | undefined {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === "\\") i++;
      else if (c === "'") quoted = false;
    } else if (c === "'") quoted = true;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && text.startsWith(separator, i)) {
      parts.push(text.slice(start, i).trim());
      start = i + separator.length;
      i += separator.length - 1;
    }
    if (depth < 0) return undefined;
  }
  if (quoted || depth !== 0) return undefined;
  parts.push(text.slice(start).trim());
  return parts;
}

/** Drops parentheses around a whole condition: ClickHouse writes `(a = 1) AND (b > 2)`. */
function unwrap(text: string): string {
  let inner = text;
  while (inner.startsWith("(") && inner.endsWith(")") && split(inner.slice(1, -1), ","))
    inner = inner.slice(1, -1).trim();
  return inner;
}

function condition(text: string) {
  text = unwrap(text);
  const notNull = /^(?:isNotNull\((\w+)\)|(\w+) IS NOT NULL)$/.exec(text);
  if (notNull) return { column: (notNull[1] ?? notNull[2])!, operator: "IS NOT NULL" };
  const match = /^(\w+) (=|!=|<>|>=|<=|>|<) (.+)$/.exec(text);
  if (!match || !OPERATORS.has(match[2]!) || !LITERAL.test(match[3]!)) return undefined;
  return { column: match[1]!, operator: match[2]!, literal: match[3]! };
}

/**
 * The view's source table key. `database` is the only database a source may
 * be in (single-database discovery), or a resolver that maps a written name
 * to a discovered table's key across the allowed databases (decision 0018).
 */
function sourceName(text: string, database: string | ((name: string) => string | undefined)) {
  if (typeof database === "function") return database(text);
  const parts = text.split(".");
  const name =
    parts.length === 2 && parts[0] === database ? parts[1] : parts.length === 1 ? parts[0] : "";
  return name && IDENTIFIER.test(name) ? name : undefined;
}

export function parseAggregateView(
  select: string | undefined,
  database: string | ((name: string) => string | undefined),
): AggregateViewDefinition | undefined {
  if (!select || select.length > 4000) return undefined;
  const text = select.replaceAll("`", "").replace(/\s+/g, " ").trim();
  if (/\b(?:JOIN|UNION|HAVING|ORDER BY|LIMIT|SETTINGS|ARRAY|WITH|PREWHERE|FINAL)\b/i.test(text))
    return undefined;
  if ((text.match(/\bSELECT\b/gi) ?? []).length !== 1) return undefined;
  const match = /^SELECT (.+) FROM ([\w.]+)(?: WHERE (.+))? GROUP BY (.+)$/.exec(text);
  if (!match) return undefined;
  const source = sourceName(match[2]!, database);
  const items = split(match[1]!, ",");
  const conditions = match[3] ? split(match[3], " AND ") : [];
  const grouped = split(match[4]!, ",");
  if (!source || !items || !conditions || !grouped) return undefined;

  const groups: { column: string; sourceColumn: string; bucket?: string; expression: string }[] =
    [];
  const states: { column: string; fn: string; argument?: string }[] = [];
  for (const item of items) {
    const parsed = /^(?:(\w+)\((\w*)\)|(\w+))(?: AS (\w+))?$/.exec(item);
    if (!parsed) return undefined;
    const [, fn, argument, column, alias] = parsed;
    if (fn?.endsWith("State")) {
      const base = fn.slice(0, -"State".length);
      if (!VERIFIABLE_STATES.has(base) || !alias) return undefined;
      if (!argument && base !== "count") return undefined;
      states.push({ column: alias, fn: base, ...(argument ? { argument } : {}) });
    } else if (fn) {
      if (!BUCKETS.has(fn) || !argument || !alias) return undefined;
      groups.push({
        column: alias,
        sourceColumn: argument,
        bucket: fn,
        expression: `${fn}(${argument})`,
      });
    } else groups.push({ column: alias ?? column!, sourceColumn: column!, expression: column! });
  }
  // Every non-state column is grouped, by its name or its expression, and nothing else is.
  const byGroup = new Set(
    grouped.map((entry) =>
      groups.findIndex((group) => entry === group.column || entry === group.expression),
    ),
  );
  if (!states.length || byGroup.has(-1) || byGroup.size !== groups.length) return undefined;
  const where = conditions.map(condition);
  if (where.some((item) => !item)) return undefined;
  const names = [
    ...groups.flatMap((group) => [group.column, group.sourceColumn]),
    ...states.flatMap((state) => [state.column, ...(state.argument ? [state.argument] : [])]),
    ...where.map((item) => item!.column),
  ];
  if (!names.every((name) => IDENTIFIER.test(name))) return undefined;
  // ClickHouse resolves a SELECT alias before a column of the same name, so a state,
  // filter or bucket that names an alias reads that expression, not the source column.
  const aliases = new Set([
    ...groups
      .filter((group) => group.bucket || group.column !== group.sourceColumn)
      .map((group) => group.column),
    ...states.map((state) => state.column),
  ]);
  const read = [
    // A group's own alias is not an alias inside its bucket: `toDate(ts) AS ts` reads ts.
    ...groups.filter((group) => group.column !== group.sourceColumn).map((g) => g.sourceColumn),
    ...states.flatMap((state) => (state.argument ? [state.argument] : [])),
    ...where.map((item) => item!.column),
  ];
  if (read.some((name) => aliases.has(name))) return undefined;
  return {
    source,
    groups: groups.map(({ column, sourceColumn, bucket }) => ({
      column,
      sourceColumn,
      ...(bucket ? { bucket } : {}),
    })),
    states,
    where: where as AggregateViewDefinition["where"],
  };
}

/**
 * The one table a materialized view reads, for any single-source `SELECT … FROM
 * <table> …` without joins, unions or subqueries, aggregate states or not.
 * Only the name is kept, resolved like `parseAggregateView`'s source.
 */
export function viewSourceTable(
  select: string | undefined,
  database: string | ((name: string) => string | undefined),
): string | undefined {
  if (!select || select.length > 4000) return undefined;
  const text = select.replaceAll("`", "").replace(/\s+/g, " ").trim();
  if (!/^SELECT /i.test(text) || /\b(?:JOIN|UNION|WITH)\b/i.test(text)) return undefined;
  if ((text.match(/\bSELECT\b/gi) ?? []).length !== 1) return undefined;
  const from = [...text.matchAll(/\bFROM ([\w.]+)/gi)];
  return from.length === 1 ? sourceName(from[0]![1]!, database) : undefined;
}
