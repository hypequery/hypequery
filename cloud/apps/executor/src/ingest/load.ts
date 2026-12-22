import {
  clickHouseString,
  createUploadTableSql,
  CsvMappingError,
  describeUploadSql,
  insertUploadSql,
  mapCsvUpload,
  mapUploadIntoTable,
  parseUploadHeader,
  sampleUploadSql,
  uploadReadStructure,
  uploadSamples,
  uploadSettingsSql,
  uploadTableName,
  type CsvTableMapping,
  type InferredColumn,
  type UploadSource,
  uploadDateOrder,
} from "@hypequery/onboard-engine/csv-mapping";
import { SAFE_IDENTIFIER } from "@hypequery/onboard-engine/introspection";
import {
  isUploadReaderPasswordHash,
  uploadDatabaseName,
} from "@hypequery/onboard-engine/upload-store";
import { CLICKHOUSE_CODES, ClickHouseError, type StoreAdmin } from "./clickhouse-admin.js";
import {
  assignedTableNames,
  assignTable,
  lockTargetTable,
  projectDropPending,
  type IngestSql,
  type UploadColumnSummary,
  type UploadJob,
} from "./jobs.js";
import type { UploadObjects } from "./s3.js";

/**
 * Decision 0023 §4: one file into the project's database, in the
 * order csv-mapping documents. Every step is safe to repeat: a retry reuses
 * the table name saved before `CREATE`, drops a partial table first, and
 * finishes a load whose table is complete but whose row wasn't updated.
 */

/** Bytes read for the header row. A header longer than this fails as no-header. */
export const HEADER_BYTES = 64 * 1024;
/** The settings profile every store has. */
export const READER_PROFILE = "hq_upload_reader";

export interface LoadDependencies {
  readonly sql: IngestSql;
  readonly admin: StoreAdmin;
  readonly objects: UploadObjects;
  /** May sign a URL first (Google Cloud), so may be async. */
  readonly source: (objectKey: string) => UploadSource | Promise<UploadSource>;
  readonly owner: string;
}

/**
 * What the worker does with the row. `tableRows`, for an append or replace,
 * is the table's total; `busy` means another append or replace holds it.
 */
export type LoadOutcome =
  | { readonly kind: "loaded"; readonly rowCount: number; readonly tableRows?: number }
  | { readonly kind: "failed"; readonly code: string; readonly message: string }
  | { readonly kind: "cancelled" }
  | { readonly kind: "busy" };

/** A failure the user sees and can act on, never a retry. */
export class UploadLoadError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "UploadLoadError";
  }
}

const FAILURE_MESSAGES = {
  internal: "We couldn't set up storage for this file. Delete it and upload it again.",
  "file-missing": "The file didn't reach storage. Delete it and upload it again.",
  "unreadable-file":
    "We couldn't read columns from this file. Check it's a CSV or TSV with a header row.",
  "value-mismatch": "A value didn't fit its column's type. Retry loading every column as text.",
  "row-count-mismatch":
    "Not every row loaded. Retry loading every column as text, or check the file.",
  "table-name-taken": "Another file took this table's name. Delete it and upload it again.",
  "target-missing":
    "The table this file was adding to is gone. Upload the file again as a new table.",
} as const;

export type LoadFailureCode = keyof typeof FAILURE_MESSAGES | CsvMappingError["code"];

function failure(code: keyof typeof FAILURE_MESSAGES) {
  return new UploadLoadError(code, FAILURE_MESSAGES[code]);
}

/**
 * ClickHouse errors the file causes: a value that doesn't parse as its type,
 * a malformed row, a file it can't infer a structure from. Anything else
 * (network, memory, auth, a server restarting) is worth retrying.
 */
const VALUE_ERRORS = new Set([
  6, // CANNOT_PARSE_TEXT
  26, // CANNOT_PARSE_QUOTED_STRING
  27, // CANNOT_PARSE_INPUT_ASSERTION_FAILED
  38, // CANNOT_PARSE_DATE
  41, // CANNOT_PARSE_DATETIME
  53, // TYPE_MISMATCH
  69, // ARGUMENT_OUT_OF_BOUND
  70, // CANNOT_CONVERT_TYPE
  72, // CANNOT_PARSE_NUMBER
  117, // INCORRECT_DATA
  321, // VALUE_IS_OUT_OF_RANGE_OF_DATA_TYPE
  354, // CANNOT_PARSE_DOMAIN_VALUE_FROM_STRING
  376, // CANNOT_PARSE_UUID
  441, // CANNOT_PARSE_IPV4
  442, // CANNOT_PARSE_IPV6
  467, // CANNOT_PARSE_BOOL
  691, // UNKNOWN_ELEMENT_OF_ENUM
]);
const FILE_ERRORS = new Set([
  636, // CANNOT_EXTRACT_TABLE_STRUCTURE
  73, // UNKNOWN_FORMAT
]);

/** A ClickHouse error the file caused, as the user's failure; null when transient. */
export function fileFailure(error: unknown): UploadLoadError | null {
  if (!(error instanceof ClickHouseError) || error.code === null) return null;
  if (VALUE_ERRORS.has(error.code)) return failure("value-mismatch");
  if (FILE_ERRORS.has(error.code)) return failure("unreadable-file");
  return null;
}

function quoteIdentifier(name: string) {
  if (!SAFE_IDENTIFIER.test(name)) throw new Error("Unsafe identifier.");
  return `\`${name}\``;
}

/** The project's database and reader, each statement idempotent; the latest hash wins. */
export function provisionSql(database: string, hash: { sha256: string; salt: string }) {
  if (!isUploadReaderPasswordHash(hash)) throw failure("internal");
  const name = quoteIdentifier(database);
  const identified = `IDENTIFIED WITH sha256_hash BY ${clickHouseString(hash.sha256)} SALT ${clickHouseString(hash.salt)}`;
  return [
    `CREATE DATABASE IF NOT EXISTS ${name}`,
    `CREATE USER IF NOT EXISTS ${name} ${identified} SETTINGS PROFILE ${clickHouseString(READER_PROFILE)}`,
    `ALTER USER ${name} ${identified}`,
    `ALTER USER ${name} SETTINGS PROFILE ${clickHouseString(READER_PROFILE)}`,
    `GRANT SELECT ON ${name}.* TO ${name}`,
  ];
}

function columnSummary(mapping: CsvTableMapping): UploadColumnSummary[] {
  return mapping.columns.map((column) => {
    // Recorded so a later append reads ambiguous dates the same way.
    const dateOrder = uploadDateOrder(column);
    return {
      name: column.name,
      source: column.source,
      type: column.type,
      asText: column.asText,
      ...(column.textReason ? { textReason: column.textReason } : {}),
      ...(column.monthFirst ? { monthFirst: true } : {}),
      ...(dateOrder ? { dateOrder } : {}),
    };
  });
}

/**
 * The table an append or replace builds before swapping it in. Uploaded
 * table names never start with `_` (`uploadIdentifier` trims it), so this
 * can't collide with one.
 */
export function stagingTableName(jobId: string) {
  const hex = jobId.replace(/-/g, "").toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) throw failure("internal");
  return `_hq_staging_${hex}`;
}

/** The comment a staging table carries, and so the table after the swap. */
export function stagingMarker(jobId: string) {
  return `hq-upload:${jobId}`;
}

async function tableComment(admin: StoreAdmin, database: string, table: string) {
  const [row] = await admin.rows<[string]>(
    `SELECT comment FROM system.tables WHERE database = ${clickHouseString(database)} AND name = ${clickHouseString(table)}`,
  );
  return row ? row[0] : null;
}

/** Reads the file's header, types and samples, and maps it as a new table would be. */
async function mapFile(
  deps: LoadDependencies,
  job: UploadJob,
  objectKey: string,
  existingTables: () => Promise<string[]>,
) {
  const { admin, objects } = deps;
  const source = await deps.source(objectKey);
  const start = await objects.readStart(objectKey, HEADER_BYTES);
  if (!start) throw failure("file-missing");
  const header = parseUploadHeader(new TextDecoder("utf-8").decode(start), job.format!);
  const described = await admin.rows<[string, string]>(describeUploadSql(job.format!, source));
  const inferred: InferredColumn[] = described.map(([name, type]) => ({ name, type }));
  const sample = job.asText ? null : sampleUploadSql(job.format!, inferred, source);
  const samples = sample
    ? uploadSamples(inferred, await admin.rows<(string | null)[]>(sample))
    : undefined;
  const mapping = mapCsvUpload({
    filename: job.filename!,
    header,
    columns: inferred,
    ...(samples ? { samples } : {}),
    existingTables: await existingTables(),
    asText: job.asText,
  });
  return { mapping, source };
}

/**
 * An append or replace: the file into a staging table shaped like the target
 * (for an append, after a copy of the target's rows), then `EXCHANGE TABLES`,
 * so readers see the old rows or the new ones, never a half-loaded or empty
 * table. The staging table carries `stagingMarker`; after the swap the target
 * does, so a retry knows the swap happened and never appends twice. The
 * target's lock (`lockTargetTable`) keeps every other rewrite out until this
 * job is loaded or failed.
 */
async function loadIntoTable(
  deps: LoadDependencies,
  job: UploadJob,
  database: string,
): Promise<LoadOutcome> {
  const { sql, admin, objects } = deps;
  const target = await lockTargetTable(sql, job);
  if (target === "busy") return { kind: "busy" };
  const staging = stagingTableName(job.id);
  const stagingRef = `${quoteIdentifier(database)}.${quoteIdentifier(staging)}`;
  if (target === "missing") {
    // An earlier attempt may have copied the target in before the target was
    // deleted; nothing else drops this job's staging table after it fails.
    await admin.command(`DROP TABLE IF EXISTS ${stagingRef} SYNC`).catch(() => undefined);
    throw failure("target-missing");
  }

  const targetRef = `${quoteIdentifier(database)}.${quoteIdentifier(target.tableName)}`;
  const marker = stagingMarker(job.id);
  const present = job.objectKey ? await objects.exists(job.objectKey) : false;

  if ((await tableComment(admin, database, target.tableName)) === marker) {
    // An earlier attempt swapped the table in: only its cleanup is left.
    await admin.command(`DROP TABLE IF EXISTS ${stagingRef} SYNC`);
    const tableRows = await count(admin, `SELECT count() FROM ${targetRef}`);
    let fileRows = job.mode === "replace" ? tableRows : 0;
    if (present && job.mode === "append" && job.format) {
      const source = await deps.source(job.objectKey!);
      fileRows = await count(
        admin,
        `SELECT count() FROM ${source({ format: job.format })} ${uploadSettingsSql(job.format)}`,
      );
    }
    if (present) await objects.delete(job.objectKey!);
    return { kind: "loaded", rowCount: fileRows, tableRows };
  }
  if (!present) throw failure("file-missing");
  const objectKey = job.objectKey!;

  const hash = { sha256: job.readerPasswordSha256 ?? "", salt: job.readerPasswordSalt ?? "" };
  for (const statement of provisionSql(database, hash)) await admin.command(statement);

  const { mapping: file, source } = await mapFile(deps, job, objectKey, async () => []);
  // Named after the target for its messages, then pointed at the staging table.
  const mapping = {
    ...mapUploadIntoTable({ file, table: target.tableName, columns: target.columns }),
    table: staging,
  };

  await admin.command(`DROP TABLE IF EXISTS ${stagingRef} SYNC`);
  try {
    await admin.command(createUploadTableSql(database, mapping, { comment: marker }));
    let previous = 0;
    if (job.mode === "append") {
      const names = mapping.columns.map((column) => quoteIdentifier(column.name)).join(", ");
      await admin.command(`INSERT INTO ${stagingRef} (${names}) SELECT ${names} FROM ${targetRef}`);
      previous = await count(admin, `SELECT count() FROM ${stagingRef}`);
    }
    await admin.command(insertUploadSql(database, mapping, source));
    const expected = await count(
      admin,
      `SELECT count() FROM ${source({ format: mapping.format, structure: uploadReadStructure(mapping) })} ${uploadSettingsSql(mapping.format)}`,
    );
    const loaded = await count(admin, `SELECT count() FROM ${stagingRef}`);
    if (loaded !== previous + expected) throw failure("row-count-mismatch");
    await admin.command(`EXCHANGE TABLES ${targetRef} AND ${stagingRef}`);
    await admin.command(`DROP TABLE IF EXISTS ${stagingRef} SYNC`);
    await objects.delete(objectKey);
    return { kind: "loaded", rowCount: expected, tableRows: loaded };
  } catch (error) {
    const fromFile = fileFailure(error);
    if (error instanceof UploadLoadError || fromFile) {
      await admin.command(`DROP TABLE IF EXISTS ${stagingRef} SYNC`);
    }
    if (fromFile?.code === "value-mismatch") {
      throw new UploadLoadError(
        "value-mismatch",
        `A value in this file didn't fit its column's type in table ${target.tableName}. Check the file, or upload it as a new table.`,
      );
    }
    if (error instanceof UploadLoadError && error.code === "row-count-mismatch") {
      throw new UploadLoadError(
        "row-count-mismatch",
        `Not every row loaded, so table ${target.tableName} was left as it was. Check the file.`,
      );
    }
    throw error;
  }
}

/**
 * For a job about to be given up on. True when its swap already committed:
 * the rows are in the table, so it must finish as loaded, never as failed
 * (the user would upload the file again and double them). Otherwise its
 * staging table, which can hold a whole copy of the target, is dropped.
 */
export async function swapCommittedOrCleared(
  deps: Pick<LoadDependencies, "sql" | "admin">,
  job: UploadJob,
): Promise<boolean> {
  if (job.mode === "new") return false;
  let database: string;
  try {
    database = uploadDatabaseName(job.projectId);
  } catch {
    return false;
  }
  const staging = `${quoteIdentifier(database)}.${quoteIdentifier(stagingTableName(job.id))}`;
  const target = await lockTargetTable(deps.sql, job);
  if (
    target !== "busy" &&
    target !== "missing" &&
    (await tableComment(deps.admin, database, target.tableName)) === stagingMarker(job.id)
  ) {
    return true;
  }
  await deps.admin.command(`DROP TABLE IF EXISTS ${staging} SYNC`);
  return false;
}

async function count(admin: StoreAdmin, sql: string) {
  const [row] = await admin.rows<[string | number]>(sql);
  return Number(row?.[0] ?? 0);
}

async function tableExists(admin: StoreAdmin, database: string, table: string) {
  const rows = await admin.rows(
    `SELECT 1 FROM system.tables WHERE database = ${clickHouseString(database)} AND name = ${clickHouseString(table)}`,
  );
  return rows.length > 0;
}

/**
 * Runs one leased load. Returns the outcome to record; throws for transient
 * failures, which the worker retries with backoff.
 */
export async function loadUpload(deps: LoadDependencies, job: UploadJob): Promise<LoadOutcome> {
  const { sql, admin, objects } = deps;
  try {
    if (await projectDropPending(sql, job.projectId)) return { kind: "cancelled" };
    if (!job.filename || !job.format) throw failure("internal");
    let database: string;
    try {
      database = uploadDatabaseName(job.projectId);
    } catch {
      throw failure("internal");
    }
    if (job.mode !== "new") return await loadIntoTable(deps, job, database);
    const hash = { sha256: job.readerPasswordSha256 ?? "", salt: job.readerPasswordSalt ?? "" };

    // A retry after the object was deleted: the table is complete if it exists.
    const present = job.objectKey ? await objects.exists(job.objectKey) : false;
    if (!present) {
      if (job.tableName && (await tableExists(admin, database, job.tableName))) {
        const rows = await count(
          admin,
          `SELECT count() FROM ${quoteIdentifier(database)}.${quoteIdentifier(job.tableName)}`,
        );
        return { kind: "loaded", rowCount: rows };
      }
      throw failure("file-missing");
    }
    const objectKey = job.objectKey!;
    const source = await deps.source(objectKey);

    for (const statement of provisionSql(database, hash)) await admin.command(statement);

    const start = await objects.readStart(objectKey, HEADER_BYTES);
    if (!start) throw failure("file-missing");
    const header = parseUploadHeader(new TextDecoder("utf-8").decode(start), job.format);

    const described = await admin.rows<[string, string]>(describeUploadSql(job.format, source));
    const inferred: InferredColumn[] = described.map(([name, type]) => ({ name, type }));
    const sample = job.asText ? null : sampleUploadSql(job.format, inferred, source);
    const samples = sample
      ? uploadSamples(inferred, await admin.rows<(string | null)[]>(sample))
      : undefined;

    const existing = async () => [
      ...(
        await admin.rows<[string]>(
          `SELECT name FROM system.tables WHERE database = ${clickHouseString(database)}`,
        )
      ).map(([name]) => name),
      ...(await assignedTableNames(sql, job)),
    ];

    let mapping = mapCsvUpload({
      filename: job.filename,
      header,
      columns: inferred,
      ...(samples ? { samples } : {}),
      existingTables: job.tableName ? [] : await existing(),
      asText: job.asText,
    });
    if (job.tableName) {
      // A retry: the name is ours. Whatever a cut-off attempt left goes first.
      mapping = { ...mapping, table: job.tableName };
      await admin.command(
        `DROP TABLE IF EXISTS ${quoteIdentifier(database)}.${quoteIdentifier(job.tableName)} SYNC`,
      );
    }

    // Two files of one project can pick the same name at once; the loser
    // remaps with the name taken (csv-mapping's TODO).
    for (let attempt = 0; ; attempt += 1) {
      if (!(await assignTable(sql, job, deps.owner, mapping.table, columnSummary(mapping)))) {
        return { kind: "cancelled" };
      }
      try {
        await admin.command(createUploadTableSql(database, mapping));
        break;
      } catch (error) {
        if (
          !(error instanceof ClickHouseError) ||
          error.code !== CLICKHOUSE_CODES.TABLE_ALREADY_EXISTS ||
          attempt >= 4
        ) {
          if (
            error instanceof ClickHouseError &&
            error.code === CLICKHOUSE_CODES.TABLE_ALREADY_EXISTS
          ) {
            throw failure("table-name-taken");
          }
          throw error;
        }
        mapping = {
          ...mapping,
          table: uploadTableName(job.filename, [...(await existing()), mapping.table]),
        };
      }
    }

    const table = `${quoteIdentifier(database)}.${quoteIdentifier(mapping.table)}`;
    try {
      await admin.command(insertUploadSql(database, mapping, source));
      const expected = await count(
        admin,
        `SELECT count() FROM ${source({ format: mapping.format, structure: uploadReadStructure(mapping) })} ${uploadSettingsSql(mapping.format)}`,
      );
      const loaded = await count(admin, `SELECT count() FROM ${table}`);
      if (expected !== loaded) throw failure("row-count-mismatch");
      await objects.delete(objectKey);
      return { kind: "loaded", rowCount: loaded };
    } catch (error) {
      // A failed load leaves no partial table for the reader to see.
      if (error instanceof UploadLoadError || fileFailure(error)) {
        await admin.command(`DROP TABLE IF EXISTS ${table} SYNC`);
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof UploadLoadError) {
      return { kind: "failed", code: error.code, message: error.message };
    }
    if (error instanceof CsvMappingError) {
      return { kind: "failed", code: error.code, message: error.message };
    }
    const fromFile = fileFailure(error);
    if (fromFile) return { kind: "failed", code: fromFile.code, message: fromFile.message };
    throw error;
  }
}
