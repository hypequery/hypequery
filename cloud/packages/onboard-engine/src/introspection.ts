import {
  parseAggregateView,
  viewSourceTable,
  type AggregateViewDefinition,
} from "./view-definition";
import type { ColumnSemantics, ColumnRoleHint } from "./column-semantics";
import type { JoinCandidateReport } from "./join-candidates";
import type { MeasureCheck } from "./measure-checks";
import type { GrainCheckResult } from "./grain-checks";
import { recentSampleScope } from "./bounded-sample";
import { samplePatterns } from "./sample-policy";
import { analyseFirstPass, type FirstPassAnalysis } from "./first-pass";
import { parseEngineMetadata, tableTtl, type EngineMetadata } from "./engine-metadata";
import { protocolTypeOf } from "./field-type";
export { protocolTypeOf } from "./field-type";
import { clickHouseSettingsForReadonlyLevel, DEFAULT_QUERY_LIMITS } from "./query-limits";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { BaseMeasure } from "./contract-versions";
import { ACCESS_PROFILE_QUERY, parseAccessProfile } from "./access-profile";
import { allowedDatabases, type ClickHouseTarget } from "./connection-input";
import { arrayParam, ClickHouseConnectionError, type ClickHouseQuery } from "./clickhouse-query";
import { resolveFieldColumn } from "./field-column";
import { quoteTable, resolveTableName, sourceOf } from "./table-ref";
import { tableSourceOf } from "./table-source";

/**
 * The only identifiers the app will put into SQL it writes itself. Anything else
 * is shown to the model as unsupported rather than quoted and escaped.
 */
export const SAFE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Sampled from the table's first rows; untrusted customer data, like comments. */
export type ColumnStats = {
  /** Approximate distinct values within the sampled rows, not the whole table. */
  readonly distinct: number;
  /** Up to three short example values, for customer review; filter before provider use. */
  readonly samples?: readonly string[];
  /** Pattern labels and lengths contain no raw example values. */
  readonly patterns?: readonly string[];
  readonly sampleLengths?: readonly number[];
};

export type DiscoveredColumn = {
  readonly name: string;
  readonly type: string;
  readonly comment: string;
  /** Safe name and a type the app can map to a protocol field type. */
  readonly supported: boolean;
  readonly stats?: ColumnStats;
  /** The assistant's view only: a named tuple's elements a dimension can read, as `column.element`. */
  readonly tupleElements?: readonly { readonly field: string; readonly type: string }[];
};

export type DiscoveredTable = {
  /**
   * The table's key and the `source` a dataset emits: the bare name in the
   * connection's default database, `database.name` in another (decision 0018).
   */
  readonly name: string;
  /** Set only for a table outside the default database; see `tableDatabase`. */
  readonly database?: string;
  readonly comment: string;
  readonly supported: boolean;
  /** ClickHouse's stored row count; absent for views and engines that don't keep one. */
  readonly rows?: number;
  readonly engine?: string;
  /** Parsed engine arguments; replication paths and replica names are excluded. */
  readonly engineMetadata?: EngineMetadata;
  readonly sortingKey?: string;
  readonly primaryKey?: string;
  readonly partitionKey?: string;
  /** Most recently modified active partition; never an arbitrary schema expression. */
  readonly recentPartitionId?: string;
  readonly samplingKey?: string;
  readonly bytes?: number;
  readonly ttl?: string;
  /** Latest active part modification, not proof of the latest business event. */
  readonly lastPartModifiedAt?: string;
  /** How many rows the column stats were sampled from. */
  readonly sampledRows?: number;
  readonly columns: readonly DiscoveredColumn[];
  /** A materialized view's parsed aggregate shape: customer-only, never in assistant context. */
  readonly viewDefinition?: AggregateViewDefinition;
};

/**
 * Tables of the connection's allowed databases.
 *
 * An interface so a host can add its own evidence fields by declaration
 * merging; the app adds its anchor search, number checks and measure
 * confirmations (`lib/semantic-draft/schema-evidence.ts`).
 */
export interface DiscoveredSchema {
  queryHistory?: import("./query-history").QueryHistoryReport;
  /** The default database: bare table names are in it. */
  readonly database: string;
  /**
   * Every database discovered, the default first; set only when there is more
   * than the default, so single-database schemas and their fingerprints are unchanged.
   */
  readonly databases?: readonly string[];
  readonly tables: readonly DiscoveredTable[];
  /** True when the table or column cap cut the listing short. */
  readonly truncated: boolean;
  readonly analysis?: FirstPassAnalysis;
  /** Customer-only verification proof; stripped at the provider boundary. */
  readonly measureChecks?: readonly MeasureCheck[];
  /** Customer-only inferred relationship candidates and query proof. */
  readonly joinCandidates?: JoinCandidateReport;
  /** Customer-only SQL, proof and examples, stripped at every provider boundary. */
  readonly grainChecks?: readonly GrainCheckResult[];
  readonly columnSemantics?: ColumnSemantics;
  /** Metadata-only role hints, without sampled values or proof. */
  readonly columnRoleHints?: readonly ColumnRoleHint[];
}

const MAX_TABLES = 300;
const MAX_COLUMNS = 5_000;
const DISCOVERY_MAX_BYTES = 4 * 1024 ** 2;
const DISCOVERY_TIMEOUT_MS = 15_000;
const MAX_COMMENT_CHARS = 500;
const MAX_TYPE_CHARS = 200;
/** Bounds the system prompt: trailing tables are dropped past this many JSON characters. */
const MAX_SCHEMA_CHARS = 200_000;
const SYSTEM_DATABASES = new Set(["system", "INFORMATION_SCHEMA", "information_schema"]);

// `currentDatabase()` is the connection's database, set by the HTTP request,
// so no customer text is ever interpolated into these queries.
// A materialized view's `TO` table is read in ClickHouse, so the full definition
// (which may name other databases or remote sources) never leaves the server.
// Its SELECT is parsed here into a simple shape (view-definition.ts) or dropped.
/** An upload's staging table and the marker comment it leaves on the table it swaps into. */
const UPLOAD_STAGING_TABLE = /^_hq_staging_[0-9a-f]{32}$/i;
const UPLOAD_MARKER = /^hq-upload:[0-9a-f-]{36}$/i;

const TABLES_QUERY = `SELECT name, comment, total_rows, total_bytes, engine, engine_full, sorting_key, primary_key, partition_key, sampling_key, if(engine = 'MaterializedView', extract(create_table_query, '^CREATE MATERIALIZED VIEW [^ ]+ TO ([^ (]+)'), '') AS view_target, if(engine = 'MaterializedView', substring(extract(create_table_query, ' AS (SELECT .*)$'), 1, 4001), '') AS view_select FROM system.tables WHERE database = currentDatabase() AND NOT is_temporary ORDER BY name LIMIT ${MAX_TABLES + 1} FORMAT JSONEachRow`;
// Optional: lack of system.parts access must not prevent schema discovery.
/** A sampled partition should hold enough rows to measure; a trickle of late rows doesn't. */
export const MIN_SAMPLE_PARTITION_ROWS = 1_000;
// The most recently modified partition with enough rows, else the most recently modified one.
export const PARTS_QUERY = `SELECT table, toString(max(modified), 'UTC') AS last_modified, argMax(partition_id, tuple(partition_rows >= ${MIN_SAMPLE_PARTITION_ROWS}, modified, partition_id)) AS recent_partition_id FROM (SELECT table, partition_id, max(modification_time) AS modified, sum(rows) AS partition_rows FROM system.parts WHERE database = currentDatabase() AND active AND table IN (SELECT name FROM system.tables WHERE database = currentDatabase() AND NOT is_temporary ORDER BY name LIMIT ${MAX_TABLES}) GROUP BY table, partition_id) GROUP BY table ORDER BY table LIMIT ${MAX_TABLES} FORMAT JSONEachRow`;
const MAX_METADATA_CHARS = 2_000;
type TableRow = {
  /** Only in the multi-database listing. */
  database?: string;
  name: string;
  comment: string;
  total_rows?: unknown;
  total_bytes?: unknown;
  engine?: string;
  engine_full?: string;
  sorting_key?: string;
  primary_key?: string;
  partition_key?: string;
  sampling_key?: string;
  view_target?: string;
  view_select?: string;
};

const COLUMNS_QUERY = `SELECT table, name, type, comment FROM system.columns WHERE database = currentDatabase() ORDER BY table, position LIMIT ${MAX_COLUMNS + 1} FORMAT JSONEachRow`;

// Several databases (decision 0018): the list is a query parameter, never
// interpolated text. The default database (`currentDatabase()`, set by the
// request) comes first, so the shared table and column caps reach it first.
const IN_DATABASES = "database IN {dbs:Array(String)}";
const DEFAULT_FIRST = "database != currentDatabase(), database";
const MULTI_TABLES_QUERY = TABLES_QUERY.replace("SELECT name,", "SELECT database, name,").replace(
  "WHERE database = currentDatabase() AND NOT is_temporary ORDER BY name",
  `WHERE ${IN_DATABASES} AND NOT is_temporary ORDER BY ${DEFAULT_FIRST}, name`,
);
const MULTI_COLUMNS_QUERY = `SELECT database, table, name, type, comment FROM system.columns WHERE ${IN_DATABASES} ORDER BY ${DEFAULT_FIRST}, table, position LIMIT ${MAX_COLUMNS + 1} FORMAT JSONEachRow`;
export const MULTI_PARTS_QUERY = `SELECT database, table, toString(max(modified), 'UTC') AS last_modified, argMax(partition_id, tuple(partition_rows >= ${MIN_SAMPLE_PARTITION_ROWS}, modified, partition_id)) AS recent_partition_id FROM (SELECT database, table, partition_id, max(modification_time) AS modified, sum(rows) AS partition_rows FROM system.parts WHERE ${IN_DATABASES} AND active AND (database, table) IN (SELECT database, name FROM system.tables WHERE ${IN_DATABASES} AND NOT is_temporary ORDER BY ${DEFAULT_FIRST}, name LIMIT ${MAX_TABLES}) GROUP BY database, table, partition_id) GROUP BY database, table ORDER BY ${DEFAULT_FIRST}, table LIMIT ${MAX_TABLES} FORMAT JSONEachRow`;

/**
 * ClickHouse can stream an exception after a 200 status, leaving a body that
 * is not JSON rows; that is a ClickHouse failure, not an app one.
 */
function jsonRows<T>(body: string): T[] {
  try {
    return body
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as T);
  } catch {
    throw new ClickHouseConnectionError("ClickHouse returned an unreadable schema listing.");
  }
}

/**
 * The executor's settings for this user: the read-only guard, which also lets
 * ClickHouse cancel a query the app abandons, plus tighter time limits. None for
 * a `readonly = 1` user, which rejects any per-query setting; its profile is
 * the limit.
 */
async function querySettingsFor<C extends ClickHouseTarget>(creds: C, run: ClickHouseQuery<C>) {
  const profile = parseAccessProfile(
    await run(creds, ACCESS_PROFILE_QUERY, {
      maxBytes: PROBE_MAX_BYTES,
      timeoutMs: PROBE_TIMEOUT_MS,
    }),
  );
  if (!profile) {
    throw new ClickHouseConnectionError("ClickHouse returned an unexpected access profile.");
  }
  return clickHouseSettingsForReadonlyLevel(profile.readonly, {
    ...DEFAULT_QUERY_LIMITS,
    maxExecutionSeconds: 10,
  });
}

export async function discoverSchema<C extends ClickHouseTarget>(
  creds: C,
  run: ClickHouseQuery<C>,
): Promise<DiscoveredSchema> {
  if (SYSTEM_DATABASES.has(creds.database)) {
    return { database: creds.database, tables: [], truncated: false };
  }
  const databases = allowedDatabases(creds).filter((name) => !SYSTEM_DATABASES.has(name));
  // One database keeps the exact queries, keys and schema shape it had before decision 0018.
  const multi = databases.length > 1;
  const keyOf = (database: string | undefined, name: string) =>
    sourceOf(database ?? creds.database, name, creds.database);

  const options = {
    maxBytes: DISCOVERY_MAX_BYTES,
    timeoutMs: DISCOVERY_TIMEOUT_MS,
    settings: await querySettingsFor(creds, run),
    ...(multi ? { params: { dbs: arrayParam(databases) } } : {}),
  };
  const [tablesBody, columnsBody, partsBody] = await Promise.all([
    run(creds, multi ? MULTI_TABLES_QUERY : TABLES_QUERY, options),
    run(creds, multi ? MULTI_COLUMNS_QUERY : COLUMNS_QUERY, options),
    run(creds, multi ? MULTI_PARTS_QUERY : PARTS_QUERY, options).catch(() => ""),
  ]);
  const tableRows = jsonRows<TableRow>(tablesBody);
  const lastModified = new Map<string, string>();
  const recentPartitions = new Map<string, string>();
  try {
    for (const row of jsonRows<{
      database?: string;
      table: string;
      last_modified: string;
      recent_partition_id?: string;
    }>(partsBody)) {
      const key = keyOf(row.database, row.table);
      if (
        typeof row.recent_partition_id === "string" &&
        /^[A-Za-z0-9_-]{1,128}$/.test(row.recent_partition_id)
      )
        recentPartitions.set(key, row.recent_partition_id);
      if (
        typeof row.last_modified === "string" &&
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(row.last_modified)
      ) {
        lastModified.set(key, row.last_modified.replace(" ", "T") + "Z");
      }
    }
  } catch {
    /* Optional metadata can be absent or unreadable. */
  }
  const columnRows = jsonRows<{
    database?: string;
    table: string;
    name: string;
    type: string;
    comment: string;
  }>(columnsBody);
  let truncated = tableRows.length > MAX_TABLES || columnRows.length > MAX_COLUMNS;

  const columns = new Map<string, DiscoveredColumn[]>();
  for (const row of columnRows.slice(0, MAX_COLUMNS)) {
    const key = keyOf(row.database, row.table);
    const list = columns.get(key) ?? [];
    list.push({
      name: row.name,
      type: row.type.slice(0, MAX_TYPE_CHARS),
      comment: (row.comment ?? "").slice(0, MAX_COMMENT_CHARS),
      supported: SAFE_IDENTIFIER.test(row.name) && protocolTypeOf(row.type) !== null,
    });
    columns.set(key, list);
  }

  const tables: DiscoveredTable[] = [];
  let size = 0;
  for (const row of tableRows.slice(0, MAX_TABLES)) {
    // An upload's append or replace builds this table, then swaps it in.
    if (UPLOAD_STAGING_TABLE.test(row.name)) continue;
    const database = row.database ?? creds.database;
    const key = keyOf(database, row.name);
    const resolve = (name: string | undefined) =>
      resolveTableName(name, database, creds.database, databases);
    const rows = countOf(row.total_rows);
    const bytes = countOf(row.total_bytes);
    const engine = row.engine?.slice(0, 100);
    // Parse only complete bounded definitions; a truncated expression could
    // falsely label a version/delete column. Never forward engine_full, which
    // can contain replication paths or credentials for remote engines.
    const full =
      row.engine_full && row.engine_full.length <= MAX_METADATA_CHARS ? row.engine_full : "";
    const ttl = tableTtl(full);
    const metadata = Object.fromEntries(
      [
        ["sortingKey", row.sorting_key],
        ["primaryKey", row.primary_key],
        ["partitionKey", row.partition_key],
        ["samplingKey", row.sampling_key],
      ]
        .filter(([, value]) => value)
        .map(([key, value]) => [key, value!.slice(0, MAX_METADATA_CHARS)]),
    );
    // A view's `TO` table and source resolve only within the allowed databases.
    const view = parseAggregateView(row.view_select, multi ? resolve : creds.database);
    const target = resolve(row.view_target);
    const source =
      view?.source ?? viewSourceTable(row.view_select, multi ? resolve : creds.database);
    const table = {
      name: key,
      ...(database === creds.database ? {} : { database }),
      comment: (UPLOAD_MARKER.test(row.comment ?? "") ? "" : (row.comment ?? "")).slice(
        0,
        MAX_COMMENT_CHARS,
      ),
      // A dotted name in the default database is not a qualified source.
      supported:
        SAFE_IDENTIFIER.test(row.name) &&
        (database === creds.database || SAFE_IDENTIFIER.test(database)),
      ...(rows === undefined ? {} : { rows }),
      ...(bytes === undefined ? {} : { bytes }),
      ...(engine
        ? {
            engine,
            engineMetadata: {
              ...parseEngineMetadata(engine, full),
              ...(target ? { target } : {}),
              ...(source ? { source } : {}),
            },
          }
        : {}),
      ...(view ? { viewDefinition: view } : {}),
      ...metadata,
      ...(ttl ? { ttl } : {}),
      ...(lastModified.has(key) ? { lastPartModifiedAt: lastModified.get(key)! } : {}),
      ...(recentPartitions.has(key) ? { recentPartitionId: recentPartitions.get(key)! } : {}),
      columns: columns.get(key) ?? [],
    };
    size += JSON.stringify(table).length + 1;
    if (size > MAX_SCHEMA_CHARS) {
      truncated = true;
      break;
    }
    tables.push(table);
  }
  const schema: DiscoveredSchema = {
    database: creds.database,
    ...(multi ? { databases } : {}),
    tables: await withColumnStats(creds, tables, options.settings, run),
    truncated,
  };
  const analysis = analyseFirstPass(schema);
  return analysis.findings.length ? { ...schema, analysis } : schema;
}

/** UInt64 arrives quoted in JSON; anything that isn't a non-negative safe integer is dropped. */
function countOf(value: unknown): number | undefined {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number >= 0
    ? number
    : undefined;
}

// Query budget: a few small read-only queries over a bounded sample, never the whole table.
export const STATS_LIMITS = {
  tables: 20,
  columnsPerTable: 30,
  sampleRows: 10_000,
  samplesPerColumn: 3,
  sampleChars: 40,
  /** Values are read this far for pattern detection, keeping each stats response bounded. */
  patternChars: 400,
  /** Serialized stats beyond this many characters are left out of the prompt. */
  maxChars: 40_000,
  concurrency: 3,
  timeoutMs: 5_000,
  /** 30 columns × 3 samples × 400 characters, UTF-8 and JSON-escaped, with headroom. */
  maxBytes: 512 * 1024,
  /** Stats are best-effort: no new table query starts after this. */
  deadlineMs: 20_000,
} as const;

/** One bounded query per table: distinct counts and a few example values over a row sample. */
export function columnStatsSql(table: string, columns: readonly string[], partitionId?: string) {
  if (partitionId !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(partitionId))
    throw new Error("Unsupported partition id");
  const sample = columns.map(quote).join(", ");
  const selects = columns.flatMap((column, index) => {
    const x = quote(column);
    return [
      `uniq(${x}) AS d${index}`,
      `groupUniqArray(${STATS_LIMITS.samplesPerColumn})(substringUTF8(toString(${x}), 1, ${STATS_LIMITS.patternChars})) AS s${index}`,
    ];
  });
  return `SELECT count() AS sampled, ${selects.join(", ")} FROM (SELECT ${sample} FROM ${quoteTable(table, unsafeIdentifier)}${partitionId && /^[A-Za-z0-9_-]{1,128}$/.test(partitionId) ? ` WHERE _partition_id = '${partitionId}'` : ""} LIMIT ${STATS_LIMITS.sampleRows}) FORMAT JSONEachRow`;
}

/**
 * Adds sampled stats to the first supported tables. Any failure, timeout or
 * budget overrun leaves that table's stats out; discovery never fails on them.
 */
async function withColumnStats<C extends ClickHouseTarget>(
  creds: C,
  tables: DiscoveredTable[],
  settings: Awaited<ReturnType<typeof querySettingsFor>>,
  run: ClickHouseQuery<C>,
): Promise<DiscoveredTable[]> {
  const deadline = Date.now() + STATS_LIMITS.deadlineMs;
  const jobs = tables
    .map((table, index) => ({
      index,
      columns:
        table.supported && recentSampleScope(table, STATS_LIMITS.sampleRows)
          ? table.columns
              .filter((column) => column.supported)
              .slice(0, STATS_LIMITS.columnsPerTable)
              .map((column) => column.name)
          : [],
    }))
    .filter((job) => job.columns.length)
    .slice(0, STATS_LIMITS.tables);
  const sampled = new Map<number, Record<string, unknown>>();
  let next = 0;
  async function worker() {
    while (next < jobs.length && Date.now() < deadline) {
      const job = jobs[next++]!;
      try {
        const body = await run(
          creds,
          columnStatsSql(
            tables[job.index]!.name,
            job.columns,
            recentSampleScope(tables[job.index]!, STATS_LIMITS.sampleRows)?.partitionId,
          ),
          {
            maxBytes: STATS_LIMITS.maxBytes,
            timeoutMs: STATS_LIMITS.timeoutMs,
            settings,
            deadlineMs: deadline,
          },
        );
        const row = jsonRows<Record<string, unknown>>(body)[0];
        if (row) sampled.set(job.index, row);
      } catch {
        // Best-effort: a table we can't sample simply has no stats.
      }
    }
  }
  await Promise.all(Array.from({ length: STATS_LIMITS.concurrency }, worker));

  let budget: number = STATS_LIMITS.maxChars;
  return tables.map((table, index) => {
    const row = sampled.get(index);
    const job = jobs.find((item) => item.index === index);
    const sampledRows = countOf(row?.sampled);
    if (!row || !job || sampledRows === undefined) return table;
    const stats = new Map<string, ColumnStats>();
    job.columns.forEach((name, column) => {
      const distinct = countOf(row[`d${column}`]);
      if (distinct === undefined) return;
      const raw = row[`s${column}`];
      const samples = Array.isArray(raw)
        ? raw
            .filter((value): value is string => typeof value === "string")
            .slice(0, STATS_LIMITS.samplesPerColumn)
        : undefined;
      stats.set(name, {
        distinct,
        ...(samples
          ? {
              samples: samples.map((value) => value.slice(0, STATS_LIMITS.sampleChars)),
              patterns: [...new Set(samples.flatMap((value) => samplePatterns(value)))],
              sampleLengths: samples.map((value) => value.length),
            }
          : {}),
      });
    });
    const cost = JSON.stringify([...stats]).length;
    if (cost > budget) return table;
    budget -= cost;
    return {
      ...table,
      sampledRows,
      columns: table.columns.map((column) => {
        const found = stats.get(column.name);
        return found ? { ...column, stats: found } : column;
      }),
    };
  });
}

export type MeasureProbe = {
  readonly dataset: string;
  readonly measure: string;
  /** `skipped`: not run, because it is past the probe cap. */
  readonly status: "ok" | "error" | "skipped";
  /** Only sanitized connection errors; never a raw SQL/database exception. */
  readonly error?: string;
};

const PROBE_CONCURRENCY = 4;
export const MAX_PROBES = 50;
const PROBE_ROWS = 10_000;
const PROBE_MAX_BYTES = 8_192;
const PROBE_TIMEOUT_MS = 15_000;

const unsafeIdentifier = () => new Error("Unsafe identifier.");

function quote(identifier: string) {
  if (!SAFE_IDENTIFIER.test(identifier)) throw new Error("Unsafe identifier.");
  return `\`${identifier}\``;
}

/**
 * The aggregate the planner emits for this measure, over plain columns only.
 * Mirrors `@hypequery/clickhouse` aggregations used by the dataset planner.
 */
function aggregateSql(measure: BaseMeasure, column: string, argColumn?: string) {
  const x = quote(column);
  switch (measure.aggregation) {
    case "sum":
      return `SUM(${x})`;
    case "count":
      return `COUNT(${x})`;
    case "countDistinct":
      return `COUNT(DISTINCT ${x})`;
    // Contract 3 (RFC 0015): Core's ClickHouse dialect compiles it to `uniq`.
    case "approxCountDistinct":
      return `uniq(${x})`;
    case "avg":
      return `AVG(${x})`;
    case "min":
      return `MIN(${x})`;
    case "max":
      return `MAX(${x})`;
    case "argMax":
    case "argMin":
      if (!argColumn) throw new Error("Missing argField.");
      return `${measure.aggregation}(${x}, ${quote(argColumn)})`;
    case "percentile": {
      const level = measure.level;
      if (typeof level !== "number" || !Number.isFinite(level) || level < 0 || level > 1) {
        throw new Error("Invalid percentile level.");
      }
      return `quantile(${level})(${x})`;
    }
    case "stddev":
      return `stddevSamp(${x})`;
    case "variance":
      return `varSamp(${x})`;
    case "merge":
      // The state function is from the protocol's allowlist, so it's a plain name.
      if (!measure.stateFunction) throw new Error("Missing stateFunction.");
      return `${measure.stateFunction}Merge(${x})`;
    default:
      // Every aggregation the protocol has is covered; a newer one reaches here untyped.
      throw new Error(
        `No probe for aggregation "${String((measure as { aggregation?: unknown }).aggregation)}".`,
      );
  }
}

/** Measure fields name a dimension (resolved to its column) or a column directly, as in the planner. */
// Pure, so browser code can import it without the ClickHouse client.
export { resolveFieldColumn };

/**
 * The bounded SQL that proves one measure runs; selects only the measured
 * columns. Fixed filters are left out: gate 2 checks their field, operator
 * and value types, and the probe proves the aggregate runs on its column.
 */
export function measureProbeSql(
  dataset: ProtocolDeploymentContractAnyVersion["datasets"][number],
  measure: BaseMeasure,
) {
  if (measure.sql) throw new Error("Unsupported measure.");
  const column = resolveFieldColumn(dataset, measure.field);
  const argColumn =
    measure.argField === undefined ? undefined : resolveFieldColumn(dataset, measure.argField);
  const table = tableSourceOf(dataset);
  if (!column || argColumn === null || table === undefined) throw new Error("Unsupported measure.");
  const selected = [...new Set([column, ...(argColumn ? [argColumn] : [])])].map(quote);
  return `SELECT ${aggregateSql(measure, column, argColumn)} FROM (SELECT ${selected.join(", ")} FROM ${quoteTable(table, unsafeIdentifier)} LIMIT ${PROBE_ROWS}) FORMAT Null`;
}

/**
 * Runs every measure once against bounded rows. Status and sanitized connection
 * failures come back; values are discarded by ClickHouse (`FORMAT Null`).
 */
export async function probeMeasures<C extends ClickHouseTarget>(
  creds: C,
  queryClickHouse: ClickHouseQuery<C>,
  contract: ProtocolDeploymentContractAnyVersion,
): Promise<MeasureProbe[]> {
  const settings = await querySettingsFor(creds, queryClickHouse);

  // Derived measures are not probed: they are arithmetic over these.
  const jobs = contract.datasets.flatMap((dataset) =>
    dataset.measures.flatMap((measure) => ("kind" in measure ? [] : [{ dataset, measure }])),
  );
  const results: MeasureProbe[] = new Array(jobs.length);
  let next = 0;

  async function worker() {
    while (next < jobs.length) {
      const index = next++;
      const { dataset, measure } = jobs[index]!;
      let status: MeasureProbe["status"] = "skipped";
      let failure: string | undefined;
      // ponytail: measures past MAX_PROBES fail the gate; batch probes if contracts grow.
      if (index < MAX_PROBES) {
        try {
          await queryClickHouse(creds, measureProbeSql(dataset, measure), {
            maxBytes: PROBE_MAX_BYTES,
            timeoutMs: PROBE_TIMEOUT_MS,
            settings,
          });
          status = "ok";
        } catch (error) {
          status = "error";
          if (error instanceof ClickHouseConnectionError)
            failure = error.kind === "access" ? `Access denied: ${error.message}` : error.message;
        }
      }
      results[index] = {
        dataset: dataset.name,
        measure: measure.name,
        status,
        ...(failure ? { error: failure } : {}),
      };
    }
  }

  await Promise.all(Array.from({ length: PROBE_CONCURRENCY }, worker));
  return results;
}
