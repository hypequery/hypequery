import { quoteTable, tableNameOf } from "./table-ref";
import type { DiscoveredColumn, DiscoveredTable } from "./introspection";
import {
  grainKeyColumns,
  quoteSampleIdentifier as quote,
  sampleWhere,
  type SampleScope,
} from "./bounded-sample";

/**
 * Bounds shared by join candidates and the assistant's check_join.
 * Each check reads every current parent row once (uniqueness needs them all)
 * and a sample of child rows; its read cap is sized to the tables' stored row
 * counts, so the per-query ceilings below fit a parent of a few
 * million rows. Time, threads and memory still bound the cost, and a group by
 * that outgrows `groupByBytesBeforeSpill` spills to disk instead of failing.
 */
export const JOIN_CANDIDATE_LIMITS = {
  tables: 20,
  perTable: 50,
  candidates: 60,
  rows: 10_000,
  distinct: 20,
  timeoutMs: 5_000,
  deadlineMs: 30_000,
  /** Ceiling on the rows one check may read, summed over every table read it plans. */
  maxRowsRead: 5_000_000,
  /** A table without a stored row count is planned at this; a larger one overflows and throws. */
  unknownTableRows: 1_000_000,
  /** Bytes a planned row may read: a key and an attribute column, uncompressed. */
  bytesPerRow: 96,
  maxBytesRead: 512 * 1024 ** 2,
  /** A sample stops at its LIMIT, but each of two threads may finish a block first. */
  sampleReadSlack: 2 * 65_536,
  groupByBytesBeforeSpill: 16 * 1024 ** 2,
  maxBytes: 8192,
  /** Split queries per candidate run, for keys that match only for some rows. */
  splits: 8,
  /** Groups a split reports; more values than this is not a low-cardinality split. */
  splitGroups: 12,
} as const;

/** Runs one bounded join probe; `limits` are that probe's planned read caps. */
export type JoinQuery = (
  sql: string,
  timeoutMs: number,
  limits?: JoinReadLimits,
) => Promise<string>;

export type JoinKey = { table: string; column: string };

function unwrapped(type: string): string {
  let current = type;
  for (let i = 0; i < 4; i++) {
    const match = /^(?:Nullable|LowCardinality)\((.*)\)$/.exec(current);
    if (!match) break;
    current = match[1]!;
  }
  return current;
}
export function keyFamily(column: DiscoveredColumn) {
  const type = unwrapped(column.type);
  return /^(?:U?Int)(?:8|16|32|64|128|256)$/.test(type)
    ? "integer"
    : /^(?:String|FixedString\(\d+\)|UUID)$/.test(type)
      ? "text"
      : /^Date(?:32|Time(?:64\([^)]*\))?)?(?:\([^)]*\))?$/.test(type)
        ? "date"
        : undefined;
}
/** A point in time (`DateTime`, `DateTime64`): never a key by name alone; a `Date` can be. */
export function timestampColumn(column: DiscoveredColumn) {
  return /^DateTime/.test(unwrapped(column.type));
}
/**
 * The plain columns in the table's sorting key, in order; expressions are
 * left out. Discovery samples a table's first rows in this order, so these
 * columns look far less varied in its stats than they are.
 */
export function sortingKeyColumns(table: DiscoveredTable): string[] {
  return (
    table.sortingKey
      ?.trim()
      .replace(/^tuple\((.*)\)$/, "$1")
      .split(",")
      .map((name) => name.trim().replace(/^`([A-Za-z_][A-Za-z0-9_]*)`$/, "$1"))
      .filter((name) => table.columns.some((column) => column.name === name)) ?? []
  );
}
export function sourceFamily(table: DiscoveredTable) {
  return table.engineMetadata?.family ?? table.engine?.replace(/^(?:Shared|Replicated)/, "");
}
export function keyColumn(table: DiscoveredTable, name: string) {
  return table.columns.find(
    (column) => column.name === name && column.supported && keyFamily(column),
  );
}

/** A column whose values are few enough to split a match rate by: enums, flags, short categories. */
export function splitColumn(table: DiscoveredTable, name: string) {
  const column = table.columns.find((item) => item.name === name && item.supported);
  if (!column) return undefined;
  const type = unwrapped(column.type);
  if (/^Enum(?:8|16)\(/.test(type) || type === "Bool") return column;
  return /^LowCardinality\(/.test(column.type.replace(/^Nullable\(/, "")) &&
    column.stats &&
    column.stats.distinct <= JOIN_CANDIDATE_LIMITS.splitGroups
    ? column
    : undefined;
}
/** Enum and Bool values are declared in the type, so they are metadata, not samples. */
export function declaredValues(column: DiscoveredColumn) {
  const type = unwrapped(column.type);
  return /^Enum(?:8|16)\(/.test(type) || type === "Bool";
}

/** Current rows, as the executor reads a versioned dataset: FINAL, then not deleted or cancelled. */
export function currentRows(
  table: DiscoveredTable,
  columns: readonly string[],
  scope?: SampleScope,
) {
  const engine = sourceFamily(table);
  if (
    ![
      "MergeTree",
      "ReplacingMergeTree",
      "CollapsingMergeTree",
      "VersionedCollapsingMergeTree",
    ].includes(engine ?? "")
  )
    throw new Error("Engine row resolution is unsupported.");
  const metadata = table.engineMetadata;
  if (
    engine === "ReplacingMergeTree" &&
    (!metadata?.versionColumn ||
      !table.columns.some((column) => column.name === metadata.versionColumn && column.supported))
  )
    throw new Error("The version column is unknown.");
  if (
    engine?.includes("Collapsing") &&
    (!metadata?.signColumn ||
      !table.columns.some((column) => column.name === metadata.signColumn && column.supported))
  )
    throw new Error("The cancellation sign is unknown.");
  const deleted = metadata?.deletedColumn;
  if (deleted && !table.columns.some((column) => column.name === deleted && column.supported))
    throw new Error("The deletion column is unsupported.");
  const predicates = [
    ...(deleted ? [`${quote(deleted)} = 0`] : []),
    ...(metadata?.signColumn ? [`${quote(metadata.signColumn)} = 1`] : []),
  ];
  const fields = [...new Set(columns)].map(quote).join(", ");
  if (scope?.kind === "row-sample") {
    const modulus = scope.modulus ?? 1;
    if (!Number.isSafeInteger(modulus) || modulus < 1) throw new Error("Unsupported sample");
    if (engine === "MergeTree") {
      // A row's part and offset in it: spread over the whole table, independent of any value.
      const where = [...predicates, `cityHash64(_part, _part_offset) % ${modulus} = 0`];
      return `SELECT ${fields} FROM ${quoteTable(table.name)} WHERE ${where.join(" AND ")} LIMIT ${JOIN_CANDIDATE_LIMITS.rows}`;
    }
    // After FINAL each current row has its own sorting key.
    const rowKey = grainKeyColumns(table);
    if (!rowKey.length) throw new Error("Engine row resolution is unsupported.");
    const inner = [...new Set([...columns, ...rowKey])].map(quote).join(", ");
    return `SELECT ${fields} FROM (SELECT ${inner} FROM ${quoteTable(table.name)} FINAL${predicates.length ? ` WHERE ${predicates.join(" AND ")}` : ""} LIMIT ${JOIN_CANDIDATE_LIMITS.maxRowsRead + 1}) WHERE cityHash64(${rowKey.map(quote).join(", ")}) % ${modulus} = 0 LIMIT ${JOIN_CANDIDATE_LIMITS.rows}`;
  }
  if (scope?.kind === "key-sample") {
    // Every partition: keys (the first column) whose hash falls in 1/modulus, then the row cap.
    const modulus = scope.modulus ?? 1;
    if (!Number.isSafeInteger(modulus) || modulus < 1) throw new Error("Unsupported sample");
    const where = `${modulus > 1 ? `cityHash64(toString(${quote(columns[0]!)})) % ${modulus} = 0` : "1"}`;
    const source =
      engine === "MergeTree"
        ? quoteTable(table.name)
        : `(SELECT ${fields} FROM ${quoteTable(table.name)} FINAL${predicates.length ? ` WHERE ${predicates.join(" AND ")}` : ""} LIMIT ${JOIN_CANDIDATE_LIMITS.maxRowsRead + 1})`;
    return `SELECT ${fields} FROM ${source}${engine === "MergeTree" && predicates.length ? ` WHERE ${predicates.join(" AND ")} AND ${where}` : ` WHERE ${where}`} LIMIT ${JOIN_CANDIDATE_LIMITS.rows}`;
  }
  if (!scope)
    return `SELECT ${fields} FROM ${quoteTable(table.name)}${engine === "MergeTree" ? "" : " FINAL"}${predicates.length ? ` WHERE ${predicates.join(" AND ")}` : ""}`;
  // LIMIT is an optimization barrier: partition filtering must follow cross-partition FINAL.
  if (engine !== "MergeTree")
    return `SELECT ${fields} FROM (SELECT ${fields}, _partition_id AS sample_partition FROM ${quoteTable(table.name)} FINAL${predicates.length ? ` WHERE ${predicates.join(" AND ")}` : ""} LIMIT ${JOIN_CANDIDATE_LIMITS.maxRowsRead + 1}) WHERE ${scope.partitionId ? `sample_partition = '${scope.partitionId}'` : "1"} LIMIT ${JOIN_CANDIDATE_LIMITS.rows}`;
  return `SELECT ${fields} FROM ${quoteTable(table.name)} WHERE ${sampleWhere(scope)} LIMIT ${JOIN_CANDIDATE_LIMITS.rows}`;
}

export function proofCount(value: unknown) {
  if (!(typeof value === "number" || typeof value === "string") || !/^\d+$/.test(String(value)))
    throw new Error("Invalid count");
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid count");
  return n;
}

const grouped = new Intl.NumberFormat("en-US");
export const formatCount = (value: number) => grouped.format(value);
/** 0.99313 → "99.3%"; never rounds a non-unique key up to 100%. */
export function formatShare(share: number) {
  const tenths = Math.floor(share * 1000) / 10;
  return `${Number.isInteger(tenths) ? tenths.toFixed(0) : tenths.toFixed(1)}%`;
}

/**
 * The parent-key facts every join check measures: duplicate keys fan out a
 * belongsTo, so the reason names how many repeat and what that does.
 */
export function repeatedKeyReason(input: {
  child: JoinKey;
  parent: JoinKey;
  parentRows: number;
  parentKeys: number;
  repeatedKeys: number;
  fanOutRows: number;
  childRows: number;
}) {
  const share = input.parentRows ? input.parentKeys / input.parentRows : 0;
  return `${formatCount(input.repeatedKeys)} ${input.parent.column} value${input.repeatedKeys === 1 ? "" : "s"} repeat in ${input.parent.table} (${formatShare(share)} unique), so ${formatCount(input.fanOutRows)} of ${formatCount(input.childRows)} sampled ${input.child.table} rows would count more than once. A many-to-one join needs a key that is unique on every current row.`;
}

/**
 * Per-query read caps. ClickHouse inlines a CTE wherever it is used,
 * so a plan lists every table read its SQL makes: `full` reads every current
 * row (a parent's uniqueness, FINAL, a key sample across partitions), while
 * `sample` stops at the row cap. The cap is the planned rows from stored row
 * counts plus headroom for rows inserted since; a table without a stored count
 * is planned at `unknownTableRows`. A plan over the ceiling is refused with its
 * numbers, never read partially.
 */
export type JoinRead = { table: DiscoveredTable; kind: "full" | "sample" };
export type JoinReadLimits = { maxRowsRead: number; maxBytesRead: number };
/** A planned check over the read ceiling: refused with its numbers, never read partially. */
export class JoinReadCeilingError extends Error {}
export function joinReadLimits(reads: readonly JoinRead[]): JoinReadLimits {
  const L = JOIN_CANDIDATE_LIMITS;
  const planned = (read: JoinRead) =>
    read.kind === "sample"
      ? Math.min(read.table.rows ?? Infinity, L.rows + L.sampleReadSlack)
      : (read.table.rows ?? L.unknownTableRows);
  const rows = reads.reduce((total, read) => total + planned(read), 0);
  if (rows > L.maxRowsRead) {
    const largest = reads
      .filter((read) => read.kind === "full")
      .sort((a, b) => planned(b) - planned(a))[0];
    throw new JoinReadCeilingError(
      `This check would read about ${formatCount(rows)} rows${largest ? ` (${largest.table.name} has ${formatCount(planned(largest))})` : ""}; a join check reads at most ${formatCount(L.maxRowsRead)}, so it wasn't run.`,
    );
  }
  const maxRowsRead = Math.min(L.maxRowsRead, Math.ceil(rows * 1.1) + L.sampleReadSlack);
  return {
    maxRowsRead,
    maxBytesRead: Math.min(L.maxBytesRead, Math.max(64 * 1024 ** 2, maxRowsRead * L.bytesPerRow)),
  };
}

const entity = (name: string) => name.toLowerCase().replace(/ies$/, "y").replace(/s$/, "");
const aliases: Record<string, string> = {
  cust: "customer",
  org: "organization",
  acct: "account",
  usr: "user",
};
const sameEntity = (stem: string, source: string) => {
  const table = tableNameOf(source);
  return (aliases[stem] ?? entity(stem)) === (aliases[entity(table)] ?? entity(table));
};
/** `customer_id` names the table `customers`; `hq_retail.orders` is the entity `order`. */
export function entityMatch(column: string, source: string) {
  return (
    /_(?:id|uuid)$/.test(column) &&
    sameEntity(column.toLowerCase().replace(/_(?:id|uuid)$/, ""), source)
  );
}
/** A reference-named column: `booking_ref`, `order_key`, `customer_id`. */
export const referenceNamed = (column: string) => /_(?:id|uuid|ref|key)$/i.test(column);
/** `order_ref` or `order_key` names the table `orders`, as `order_id` does. */
export function referenceEntity(column: string, source: string) {
  const match = /^(.+)_(?:ref|key)$/i.exec(column);
  return Boolean(match && sameEntity(match[1]!.toLowerCase(), source));
}

/** A shared descriptive column whose agreement can corroborate an integer key. */
export function attributeColumn(
  left: DiscoveredTable,
  right: DiscoveredTable,
  keys: readonly string[],
) {
  return ["email", "external_id", "created_at", "country"].find(
    (name) =>
      !keys.includes(name) &&
      left.columns.some((column) => column.name === name && column.supported) &&
      right.columns.some((column) => column.name === name && column.supported),
  );
}
