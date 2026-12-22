import { createHash } from "node:crypto";
import { schemaDatabases, tableNameOf } from "./table-ref";
import type { DiscoveredSchema } from "./introspection";
import {
  DEFAULT_SAMPLE_POLICY,
  samplePatterns,
  sensitiveName,
  sendColumnSamples,
  type SamplePolicy,
} from "./sample-policy";

export const QUERY_HISTORY_PRIVACY_LIMITS = {
  queryBytes: 65_536,
  tokens: 2_000,
  shapeBytes: 8_192,
  dictionaryValues: 30,
  valueChars: 80,
} as const;

/** Only this result, never the input query, may be persisted by the history reader. */
export type PrivateQueryShape = {
  readonly kind: "private-query-shape";
  readonly version: 1;
  readonly shape: string;
  readonly hash: string;
  readonly dictionary: readonly { table: string; column: string; value: string }[];
};
export type QueryHistoryPrivacyResult =
  | { readonly ok: true; readonly observation: PrivateQueryShape }
  | { readonly ok: false; readonly reason: "personal-data" | "unsupported-syntax" | "budget" };

type Token = { kind: "word" | "identifier" | "literal" | "symbol"; text: string };
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
// A deliberately narrow shape grammar. Unknown SQL stays unavailable, never copied verbatim.
const KEYWORDS = new Set(
  `SELECT WITH FROM JOIN INNER LEFT RIGHT FULL OUTER CROSS ALL ANY AS ON USING WHERE PREWHERE
   GROUP BY ORDER ASC DESC NULLS FIRST LAST HAVING LIMIT OFFSET DISTINCT FINAL UNION INTERSECT EXCEPT
   AND OR NOT IN GLOBAL IS NULL TRUE FALSE LIKE ILIKE BETWEEN EXISTS CASE WHEN THEN ELSE END
   OVER PARTITION ROWS RANGE UNBOUNDED PRECEDING FOLLOWING CURRENT ROW WINDOW
   INTERVAL SECOND MINUTE HOUR DAY WEEK MONTH QUARTER YEAR DATE DATETIME DATETIME64
   SUM COUNT AVG MIN MAX UNIQ UNIQEXACT COUNTDISTINCT ARGMAX ARGMIN ROUND ABS COALESCE IF IFNULL
   NULLIF MULTIIF TOSTRING TODATE TODATETIME TOSTARTOFDAY TOSTARTOFMONTH TOSTARTOFWEEK
   TOYEAR TOMONTH TODAY NOW CAST STRING INT8 INT16 INT32 INT64 INT128 INT256 UINT8 UINT16
   UINT32 UINT64 UINT128 UINT256 FLOAT32 FLOAT64 DECIMAL DECIMAL32 DECIMAL64 DECIMAL128
   DECIMAL256 NULLABLE LOWCARDINALITY ARRAY TUPLE`
    .split(/\s+/)
    .filter(Boolean),
);

function tokenize(sql: string): Token[] | null {
  const tokens: Token[] = [];
  for (let i = 0; i < sql.length;) {
    const rest = sql.slice(i);
    const space = /^\s+/.exec(rest);
    if (space) {
      i += space[0].length;
      continue;
    }
    if (rest.startsWith("--")) {
      const end = sql.indexOf("\n", i + 2);
      i = end < 0 ? sql.length : end + 1;
      continue;
    }
    if (rest.startsWith("/*")) {
      const end = sql.indexOf("*/", i + 2);
      if (end < 0 || sql.slice(i + 2, end).includes("/*")) return null;
      i = end + 2;
      continue;
    }
    const char = sql[i]!;
    if (char === "'" || char === '"' || char === "`") {
      let text = "",
        closed = false;
      i++;
      while (i < sql.length) {
        const next = sql[i++]!;
        if (next === char) {
          if (sql[i] === char) {
            text += char;
            i++;
          } else {
            closed = true;
            break;
          }
        } else if (next === "\\") {
          const escaped = sql[i++];
          if (escaped === undefined) return null;
          if (escaped === "x") {
            const hex = sql.slice(i, i + 2);
            if (!/^[\da-f]{2}$/i.test(hex)) return null;
            text += String.fromCharCode(parseInt(hex, 16));
            i += 2;
          } else {
            const escapes: Record<string, string> = {
              n: "\n",
              r: "\r",
              t: "\t",
              b: "\b",
              f: "\f",
              "0": "\0",
              "\\": "\\",
              "'": "'",
              '"': '"',
              "`": "`",
            };
            if (!(escaped in escapes)) return null;
            text += escapes[escaped];
          }
        } else text += next;
      }
      if (!closed || (char !== "'" && !IDENTIFIER.test(text))) return null;
      tokens.push({ kind: char === "'" ? "literal" : "identifier", text });
    } else {
      const number = /^(?:0x[\da-f]+|\d+(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)/i.exec(rest);
      const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest);
      const symbol = /^(?:<=|>=|!=|<>|==|\|\||&&|[(),.\[\]+*/%=<>:;-])/.exec(rest);
      if (number) {
        tokens.push({ kind: "literal", text: number[0] });
        i += number[0].length;
      } else if (word) {
        tokens.push({
          kind: /^(?:true|false)$/i.test(word[0]) ? "literal" : "word",
          text: word[0],
        });
        i += word[0].length;
      } else if (symbol) {
        tokens.push({ kind: "symbol", text: symbol[0] });
        i += symbol[0].length;
      } else return null;
    }
    if (tokens.length > QUERY_HISTORY_PRIVACY_LIMITS.tokens) return null;
  }
  if (tokens.at(-1)?.kind === "symbol" && tokens.at(-1)?.text === ";") tokens.pop();
  if (tokens.some((token) => token.text === ";" && token.kind === "symbol")) return null;
  return tokens;
}

/**
 * Q5 runs before storage, logging or provider use. Drop any P4 query, discard all
 * comments/literals, and retain only known schema identifiers and SQL grammar.
 * Dictionary exceptions require a prevalidated small dictionary and sample consent.
 */
export function privateQueryShape(
  sql: string,
  schema: DiscoveredSchema,
  options: {
    samplePolicy?: SamplePolicy;
    dictionaries?: readonly { table: string; column: string; values: readonly string[] }[];
  } = {},
): QueryHistoryPrivacyResult {
  if (Buffer.byteLength(sql) > QUERY_HISTORY_PRIVACY_LIMITS.queryBytes)
    return { ok: false, reason: "budget" };
  if (samplePatterns(sql).length) return { ok: false, reason: "personal-data" };
  const tokens = tokenize(sql);
  if (!tokens || !["SELECT", "WITH"].includes(tokens[0]?.text.toUpperCase() ?? ""))
    return { ok: false, reason: "unsupported-syntax" };
  if (tokens.some((token) => token.kind === "literal" && samplePatterns(token.text).length))
    return { ok: false, reason: "personal-data" };
  const known = new Set(
    [
      ...schemaDatabases(schema),
      ...schema.tables.flatMap((table) => [
        tableNameOf(table.name),
        ...table.columns.map((column) => column.name),
      ]),
    ].filter((name) => IDENTIFIER.test(name)),
  );
  const aliases = new Map<string, string>();
  for (let i = 0; i < tokens.length - 1; i++) {
    const token = tokens[i]!,
      next = tokens[i + 1]!;
    if (
      token.kind === "word" &&
      token.text.toUpperCase() === "AS" &&
      ["word", "identifier"].includes(next.kind) &&
      !KEYWORDS.has(next.text.toUpperCase())
    )
      if (!aliases.has(next.text)) aliases.set(next.text, `alias_${aliases.size + 1}`);
  }
  // Only a single unambiguous table can contribute dictionary literals in this first boundary.
  const referenced = new Set<string>();
  for (let i = 0; i < tokens.length - 1; i++) {
    if (
      tokens[i]!.kind === "word" &&
      ["FROM", "JOIN"].includes(tokens[i]!.text.toUpperCase()) &&
      ["word", "identifier"].includes(tokens[i + 1]!.kind)
    ) {
      let name = tokens[i + 1]!.text;
      if (tokens[i + 2]?.text === ".") name = tokens[i + 3]?.text ?? "";
      if (schema.tables.some((table) => table.name === name)) referenced.add(name);
    }
  }
  const words = tokens
    .filter((token) => token.kind === "word")
    .map((token) => token.text.toUpperCase());
  const simpleDictionaryQuery =
    words.filter((word) => word === "SELECT").length === 1 &&
    words.filter((word) => word === "FROM").length === 1 &&
    !words.some((word) => ["WITH", "AS", "JOIN", "UNION", "INTERSECT", "EXCEPT"].includes(word));
  const dictionary: { table: string; column: string; value: string }[] = [];
  const shape: string[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token.kind === "symbol") {
      shape.push(token.text);
      continue;
    }
    if (token.kind === "literal") {
      shape.push("?");
      const left = tokens[index - 2];
      const columnName =
        tokens[index - 1]?.text === "=" && left && ["word", "identifier"].includes(left.kind)
          ? left.text
          : undefined;
      const table =
        simpleDictionaryQuery && referenced.size === 1
          ? schema.tables.find((table) => referenced.has(table.name))
          : undefined;
      const column = table?.columns.find(
        (column) => column.name === columnName && column.supported,
      );
      const approved = options.dictionaries?.find(
        (item) => item.table === table?.name && item.column === columnName,
      );
      if (
        table &&
        (tokens[index - 3]?.text !== "." || tokens[index - 4]?.text === table.name) &&
        column &&
        approved &&
        approved.values.length > 0 &&
        approved.values.length <= QUERY_HISTORY_PRIVACY_LIMITS.dictionaryValues &&
        token.text.length <= QUERY_HISTORY_PRIVACY_LIMITS.valueChars &&
        /^[\p{L}\p{N} _.\-]+$/u.test(token.text) &&
        approved.values.includes(token.text) &&
        !sensitiveName(column.name) &&
        !column.stats?.patterns?.length &&
        sendColumnSamples(
          options.samplePolicy ?? DEFAULT_SAMPLE_POLICY,
          table.name,
          column.name,
          false,
        )
      ) {
        dictionary.push({ table: table.name, column: column.name, value: token.text });
      }
      continue;
    }
    if (token.kind === "word" && KEYWORDS.has(token.text.toUpperCase()))
      shape.push(token.text.toUpperCase());
    else if (aliases.has(token.text)) shape.push(`\`${aliases.get(token.text)}\``);
    else if (known.has(token.text)) shape.push(`\`${token.text}\``);
    else return { ok: false, reason: "unsupported-syntax" };
  }
  const text = shape.join(" ");
  if (Buffer.byteLength(text) > QUERY_HISTORY_PRIVACY_LIMITS.shapeBytes)
    return { ok: false, reason: "budget" };
  return {
    ok: true,
    observation: {
      kind: "private-query-shape",
      version: 1,
      shape: text,
      hash: createHash("sha256").update(text).digest("hex"),
      dictionary: [
        ...new Map(
          dictionary.map((value) => [`${value.table}.${value.column}:${value.value}`, value]),
        ).values(),
      ],
    },
  };
}
