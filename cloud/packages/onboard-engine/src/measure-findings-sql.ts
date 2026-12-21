import { quoteTable } from "./table-ref";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import {
  grainKeyColumns,
  quoteSampleIdentifier as quote,
  recentSampleScope,
  SAMPLE_IDENTIFIER,
  sampleWhere,
} from "./bounded-sample";
import { entityMatch } from "./join-candidates";
import { idLike, nameParts } from "./name-parts";
import type { DiscoveredColumn, DiscoveredSchema, DiscoveredTable } from "./introspection";
import { resolveFieldColumn } from "./introspection";
import type { ParentLink } from "./measure-finding-types";
import { tableSourceOf } from "./table-source";

/** The budget per table: a few small capped reads, never the whole table. */
export const MEASURE_FINDING_LIMITS = {
  /** Up to two per scale column (its ranges, then which split separates them), snapshot and flags. */
  queriesPerTable: 8,
  scaleColumns: 3,
  ownSplits: 8,
  parentSplits: 6,
  parents: 2,
  splitDistinct: 30,
  scaleDistinct: 101,
  sampleRows: 10_000,
  /** Parents joined for a split are read whole, so only small ones are. */
  parentRows: 100_000,
  /** Narrow flag counts read every row of tables up to this size, a sample beyond it. */
  fullScanRows: 1_000_000,
  flagKeys: 100_000,
  snapshotPairs: 3,
  flagColumns: 8,
  timeoutMs: 1_500,
  deadlineMs: 8_000,
  maxBytes: 65_536,
} as const;

const L = MEASURE_FINDING_LIMITS;

/** The type under Nullable/LowCardinality wrappers. */
export function baseType(type: string): string {
  let current = type.trim();
  for (let i = 0; i < 4; i++) {
    const match = /^(?:Nullable|LowCardinality)\((.*)\)$/.exec(current);
    if (!match) break;
    current = match[1]!.trim();
  }
  return current;
}
const NUMERIC = /^(?:U?Int(?:8|16|32|64)|Float(?:32|64)|Decimal(?:32|64|128)?\(.*\))$/;
export const DATE_TYPE = /^(?:Date|Date32|DateTime|DateTime64)(?:\(.*\))?$/;
const UNSET_LABELS = new Set(["", "none", "n/a", "na", "null", "unknown"]);
/** A column that can hold "no value": Nullable, a string, or an enum with a none-like label. */
export function canBeUnset(type: string) {
  if (/(?:^|\()Nullable\(/.test(type.trim())) return true;
  if (/^(?:String|FixedString\(\d+\))$/.test(baseType(type))) return true;
  return enumValues(type).some((label) => UNSET_LABELS.has(label.toLowerCase()));
}
const isEnum = (type: string) => /^Enum(?:8|16)\(/.test(baseType(type));
const usable = (column: DiscoveredColumn) =>
  column.supported && SAMPLE_IDENTIFIER.test(column.name);

/** The labels of an Enum type, e.g. Enum8('none' = 0, 'nps' = 1) → none, nps. */
export function enumValues(type: string): string[] {
  if (!isEnum(type)) return [];
  return [...baseType(type).matchAll(/'((?:[^'\\]|\\.)*)'\s*=\s*-?\d+/g)].map((match) =>
    match[1]!.replace(/\\(.)/g, "$1"),
  );
}

// Flag columns that mark rows most numbers leave out; the engine's own is_deleted is excluded.
const FLAG_PARTS = new Set([
  "test",
  "internal",
  "spam",
  "bot",
  "empty",
  "blank",
  "deleted",
  "demo",
  "staff",
  "fake",
  "dummy",
  "sandbox",
  "qa",
  "seed",
  "junk",
]);
export function flagColumn(table: DiscoveredTable, column: DiscoveredColumn) {
  const parts = nameParts(column.name);
  const type = baseType(column.type);
  return (
    usable(column) &&
    (type === "Bool" || type === "UInt8") &&
    parts[0] === "is" &&
    parts.slice(1).some((part) => FLAG_PARTS.has(part)) &&
    column.name !== table.engineMetadata?.deletedColumn
  );
}

// Name parts of counts, totals and amounts: numbers that differ by group, never rating scales.
const COUNT_PARTS = new Set([
  "count",
  "counts",
  "cnt",
  "total",
  "totals",
  "sum",
  "amount",
  "qty",
  "quantity",
  "num",
  "number",
  "revenue",
  "price",
  "cost",
  "fee",
  "fare",
  "minutes",
  "seconds",
  "ms",
  "duration",
  "bytes",
  "size",
  "rows",
  "views",
  "clicks",
]);

/**
 * Numbers that may be ratings or scores: few distinct values, not keys, ids,
 * flags, counts or a summing table's totals (its numbers are sums by design).
 */
export function scaleColumns(table: DiscoveredTable) {
  const keys = new Set(grainKeyColumns(table));
  const family =
    table.engineMetadata?.family ?? table.engine?.replace(/^(?:Shared|Replicated)/, "");
  if (/^(?:Summing|Aggregating)MergeTree$/.test(family ?? "")) return [];
  return table.columns
    .filter(
      (column) =>
        usable(column) &&
        NUMERIC.test(baseType(column.type)) &&
        !idLike(column.name) &&
        !keys.has(column.name) &&
        !["is", "has"].includes(nameParts(column.name)[0] ?? "") &&
        !nameParts(column.name).some((part) => COUNT_PARTS.has(part)) &&
        (column.stats
          ? column.stats.distinct >= 3 && column.stats.distinct <= L.scaleDistinct
          : /^U?Int(?:8|16)$/.test(baseType(column.type))),
    )
    .slice(0, L.scaleColumns);
}

/** Low-cardinality columns a scale could depend on: enums, booleans and short string lists. */
export function splitColumns(table: DiscoveredTable, except: readonly string[], limit: number) {
  return table.columns
    .filter((column) => {
      if (!usable(column) || except.includes(column.name) || idLike(column.name)) return false;
      const type = baseType(column.type);
      const distinct = column.stats?.distinct;
      if (distinct !== undefined && (distinct < 2 || distinct > L.splitDistinct)) return false;
      return (
        isEnum(column.type) ||
        type === "Bool" ||
        (/^(?:String|FixedString\(\d+\))$/.test(type) && distinct !== undefined)
      );
    })
    .slice(0, limit);
}

/** Parents a table reaches: drafted belongsTo relationships first, then matching key names. */
export function parentLinks(
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
  table: string,
  selected: readonly string[],
): ParentLink[] {
  const child = schema.tables.find((item) => item.name === table);
  if (!child) return [];
  const links = new Map<string, ParentLink>();
  const add = (link: ParentLink) => {
    const parent = schema.tables.find((item) => item.name === link.table);
    const ok = (t: DiscoveredTable | undefined, name: string) =>
      t?.columns.some((column) => column.name === name && usable(column));
    if (link.table !== table && parent?.supported && ok(child, link.from) && ok(parent, link.to))
      links.set(`${link.table}.${link.from}`, links.get(`${link.table}.${link.from}`) ?? link);
  };
  for (const dataset of contract.datasets.filter((item) => item.source === table))
    for (const relationship of dataset.relationships) {
      if (relationship.kind !== "belongsTo" || (relationship.keys?.length ?? 1) > 1) continue;
      const target = contract.datasets.find((item) => item.name === relationship.target);
      const from = resolveFieldColumn(dataset, String(relationship.from));
      const to = target && resolveFieldColumn(target, String(relationship.to));
      const table = target && tableSourceOf(target);
      if (table && from && to) add({ table, from, to, relationship: String(relationship.name) });
    }
  for (const column of child.columns.filter((item) => /_(?:id|uuid)$/i.test(item.name)))
    for (const parent of schema.tables) {
      if (parent.name === table || !selected.includes(parent.name)) continue;
      if (!entityMatch(column.name, parent.name)) continue;
      const to =
        parent.columns.find((item) => item.name === column.name) ??
        parent.columns.find((item) => item.name === "id");
      if (to) add({ table: parent.name, from: column.name, to: to.name });
    }
  return [...links.values()];
}

/** Whether every row fits a narrow full read (a few columns of a table up to fullScanRows). */
export const readsWhole = (table: DiscoveredTable) =>
  table.rows !== undefined && table.rows <= L.fullScanRows;

/**
 * Rows a check reads: every row of a table up to fullScanRows (a recent
 * partition can hold a single project), else a recent partition or the first
 * rows, capped. Only the named columns are read.
 */
export function sampleFrom(table: DiscoveredTable, columns: readonly string[], final = false) {
  const names = [...new Set(columns)].map(quote).join(", ");
  if (readsWhole(table))
    return `(SELECT ${names} FROM ${quoteTable(table.name)}${final ? " FINAL" : ""})`;
  const scope = recentSampleScope(table, L.sampleRows);
  if (!scope) return undefined;
  return `(SELECT ${names} FROM ${quoteTable(table.name)}${final ? " FINAL" : ""} WHERE ${sampleWhere(scope)} LIMIT ${L.sampleRows})`;
}

export type ParentSplits = { link: ParentLink; columns: readonly DiscoveredColumn[] };
export type NamedKindColumn = { column: string; split: number };

/**
 * One query per scale column: its min, max and rows per value of each split
 * column (own and through up to two small parents), and, for columns named
 * after an enum value of a split (nps_group beside score_type 'nps'), the
 * rows per split value where that column is set.
 */
export function scaleSql(
  table: DiscoveredTable,
  column: string,
  own: readonly DiscoveredColumn[],
  parents: readonly ParentSplits[],
  named: readonly NamedKindColumn[],
) {
  const childColumns = [
    column,
    ...own.map((item) => item.name),
    ...parents.map((parent) => parent.link.from),
    ...named.map((item) => item.column),
  ];
  const sample = sampleFrom(table, childColumns);
  if (!sample) return undefined;
  const keys = splitKeys(own, parents);
  const value = `toFloat64(c.${quote(column)})`;
  const selects = keys.flatMap((key, i) => rangeMaps(key, value, i));
  const sets = named.map(
    (item, i) =>
      `sumMap([${keys[item.split]}], [toUInt64(NOT (isNull(c.${quote(item.column)}) OR lower(toString(c.${quote(item.column)})) IN ('', 'none', 'n/a', 'na', 'null', 'unknown')))]) AS z${i}`,
  );
  // Half steps (4.5 stars) still read as a rating; finer fractions don't.
  return `SELECT count() AS rows, countIf(${value} * 2 != round(${value} * 2)) AS fractional, min(${value}) AS lo, max(${value}) AS hi, ${[...selects, ...sets].join(", ")} FROM (SELECT * FROM ${sample} WHERE isNotNull(${quote(column)})) AS c ${parentJoins(parents)} FORMAT JSONEachRow`;
}

/** Each split's value per sampled row: own columns, then parents' through their join. */
function splitKeys(own: readonly DiscoveredColumn[], parents: readonly ParentSplits[]) {
  return [
    ...own.map((item) => `ifNull(toString(c.${quote(item.name)}), '')`),
    ...parents.flatMap((parent, p) =>
      parent.columns.map(
        (item) => `if(p${p}.hq_m = 1, ifNull(toString(p${p}.${quote(item.name)}), ''), '')`,
      ),
    ),
  ];
}
const rangeMaps = (key: string, value: string, i: number) => [
  `minMap([${key}], [${value}]) AS mn${i}`,
  `maxMap([${key}], [${value}]) AS mx${i}`,
  `sumMap([${key}], [toUInt64(1)]) AS n${i}`,
];
const parentJoins = (parents: readonly ParentSplits[]) =>
  parents
    .map(
      (parent, p) =>
        `LEFT ANY JOIN (SELECT ${quote(parent.link.to)} AS hq_k, 1 AS hq_m${parent.columns.map((item) => `, ${quote(item.name)}`).join("")} FROM ${quoteTable(parent.link.table)} LIMIT ${L.parentRows}) AS p${p} ON c.${quote(parent.link.from)} = p${p}.hq_k`,
    )
    .join(" ");

/**
 * The scale column's range per combination of the candidate splits' values
 * (`picks` index the splits of `scaleSql`), joined by `\x1f` into one key, so
 * the rules can tell which split keeps each of its groups on one scale.
 */
export function crossScaleSql(
  table: DiscoveredTable,
  column: string,
  own: readonly DiscoveredColumn[],
  parents: readonly ParentSplits[],
  picks: readonly number[],
) {
  const sample = sampleFrom(table, [
    column,
    ...own.map((item) => item.name),
    ...parents.map((parent) => parent.link.from),
  ]);
  if (!sample || picks.length < 2) return undefined;
  const keys = splitKeys(own, parents);
  const key = `arrayStringConcat([${picks.map((i) => keys[i]!).join(", ")}], '\\x1F')`;
  const value = `toFloat64(c.${quote(column)})`;
  return `SELECT count() AS rows, ${rangeMaps(key, value, 0).join(", ")} FROM (SELECT * FROM ${sample} WHERE isNotNull(${quote(column)})) AS c ${parentJoins(parents)} FORMAT JSONEachRow`;
}

export type SnapshotPair = { entity: string; date: string };

/** Candidate (entity, date) keys: sorting-key pairs first, then id-like columns with a date. */
export function snapshotPairs(table: DiscoveredTable): SnapshotPair[] {
  const keys = grainKeyColumns(table);
  const columns = table.columns.filter(usable);
  const dates = columns.filter((column) => DATE_TYPE.test(baseType(column.type)));
  const entities = columns.filter(
    (column) =>
      !DATE_TYPE.test(baseType(column.type)) &&
      !/^Float/.test(baseType(column.type)) &&
      (idLike(column.name) || keys.includes(column.name)),
  );
  const pairs = entities.flatMap((entity) =>
    dates.map((date) => ({
      entity: entity.name,
      date: date.name,
      keyed: Number(keys.includes(entity.name)) + Number(keys.includes(date.name)),
    })),
  );
  return pairs
    .sort((a, b) => b.keyed - a.keyed)
    .slice(0, L.snapshotPairs)
    .map(({ entity, date }) => ({ entity, date }));
}

/** Rows, distinct keys, entities and dates per candidate pair over the sample (FINAL for Replacing). */
export function snapshotSql(table: DiscoveredTable, pairs: readonly SnapshotPair[]) {
  const final = /ReplacingMergeTree$/.test(table.engine ?? "");
  const sample = sampleFrom(
    table,
    pairs.flatMap((pair) => [pair.entity, pair.date]),
    final,
  );
  if (!sample) return undefined;
  const selects = pairs.map(
    (pair, i) =>
      `uniqExact(tuple(${quote(pair.entity)}, ${quote(pair.date)})) AS k${i}, uniqExact(${quote(pair.entity)}) AS e${i}, uniqExact(${quote(pair.date)}) AS d${i}`,
  );
  return `SELECT count() AS rows, ${selects.join(", ")} FROM ${sample} FORMAT JSONEachRow`;
}

export type ParentFlag = { link: ParentLink; column: string };

/** True rows per flag column, and rows pointing at flagged parent rows. */
export function flagSql(
  table: DiscoveredTable,
  flags: readonly string[],
  parents: readonly ParentFlag[],
) {
  const columns = [...flags, ...parents.map((parent) => parent.link.from)];
  const from = sampleFrom(table, columns);
  if (!from) return undefined;
  const selects = [
    ...flags.map((flag, i) => `countIf(toUInt8(${quote(flag)}) = 1) AS g${i}`),
    ...parents.map(
      (parent, i) =>
        `countIf(${quote(parent.link.from)} IN (SELECT ${quote(parent.link.to)} FROM ${quoteTable(parent.link.table)} WHERE toUInt8(${quote(parent.column)}) = 1 LIMIT ${L.flagKeys})) AS h${i}`,
    ),
  ];
  return `SELECT count() AS rows, ${selects.join(", ")} FROM ${from} FORMAT JSONEachRow`;
}

/** One JSONEachRow row; UInt64 counts arrive quoted. */
export function parseRow(body: string): Record<string, unknown> {
  const row: unknown = JSON.parse(body.trim().split("\n")[0] ?? "");
  if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Invalid result");
  return row as Record<string, unknown>;
}
export function countOf(value: unknown): number {
  const number = typeof value === "string" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number)) throw new Error("Invalid count");
  return number;
}
/** A `minMap`-style result: [[keys], [values]]. */
export function mapOf(value: unknown): Map<string, number> {
  if (!Array.isArray(value) || value.length !== 2) throw new Error("Invalid map");
  const [keys, values] = value as [unknown, unknown];
  if (!Array.isArray(keys) || !Array.isArray(values) || keys.length !== values.length)
    throw new Error("Invalid map");
  return new Map(keys.map((key, i) => [String(key), countOf(values[i])]));
}
