import { protocolTypeOf } from "./field-type";
import { SAFE_IDENTIFIER } from "./introspection";
import {
  CsvMappingError,
  MAX_UPLOAD_IDENTIFIER_LENGTH,
  parseUploadHeader,
  uniqueIdentifier,
  uploadColumnNames,
  uploadFormatFor,
  uploadIdentifier,
  uploadStructureMismatch,
  type CsvUploadFormat,
} from "./csv-header";

export {
  CsvMappingError,
  MAX_UPLOAD_IDENTIFIER_LENGTH,
  parseUploadHeader,
  uniqueIdentifier,
  uploadColumnNames,
  uploadFormatFor,
  uploadIdentifier,
  uploadStructureMismatch,
  type CsvUploadFormat,
};

/**
 * Decision 0023: how an uploaded file becomes a table in the hosted
 * upload store. Pure, so the web tier can preview names and the ingest worker
 * can apply them identically.
 *
 * The worker, for one file:
 *
 * 1. reads the first bytes and parses the header row with `parseUploadHeader`;
 * 2. runs `describeUploadSql` (ClickHouse infers each column's type);
 * 3. runs `sampleUploadSql`, if it returns a query, and passes the rows
 *    through `uploadSamples`;
 * 4. builds the mapping with `mapCsvUpload`, then runs `createUploadTableSql`
 *    and `insertUploadSql`.
 *
 * ClickHouse never reads the header: every read skips the first record and
 * addresses columns by position (`c1`, `c2`, …). Headers can repeat or be
 * blank, which ClickHouse's `…WithNames` formats refuse or silently drop.
 * The header names columns here, through `uploadIdentifier`.
 *
 * Every name this module produces passes `SAFE_IDENTIFIER` and every type
 * passes `protocolTypeOf`, so discovery offers every column of an uploaded
 * table and the assistant can model all of it. Headers are untrusted and
 * never reach SQL.
 */

/** Per table; with 20 tables a project stays under discovery's 5,000-column cap. */
export const MAX_UPLOAD_COLUMNS = 250;
/**
 * Rows `sampleUploadSql` reads to check numbers and dates as written. Values
 * past the sample aren't checked, just as ClickHouse infers types from the
 * first rows only.
 */
export const UPLOAD_SAMPLE_ROWS = 10_000;

/**
 * Settings for `DESC` and the load, so inference and loading read the file
 * the same way. Every column is Nullable: spreadsheets have empty cells, and
 * an empty number must load as NULL, not 0.
 */
export const CSV_INFERENCE_SETTINGS = Object.freeze({
  schema_inference_make_columns_nullable: 1,
  input_format_try_infer_datetimes: 1,
  date_time_input_format: "best_effort",
});

/** Every read of an upload's file: inference settings, header row skipped. */
export function uploadReadSettings(format: CsvUploadFormat) {
  const skip =
    format === "CSV" ? "input_format_csv_skip_first_lines" : "input_format_tsv_skip_first_lines";
  return { ...CSV_INFERENCE_SETTINGS, [skip]: 1 } as Readonly<Record<string, string | number>>;
}

/** `SETTINGS …` for every read of an upload's file. */
export function uploadSettingsSql(format: CsvUploadFormat) {
  return `SETTINGS ${Object.entries(uploadReadSettings(format))
    .map(
      ([name, value]) => `${name} = ${typeof value === "string" ? clickHouseString(value) : value}`,
    )
    .join(", ")}`;
}

/**
 * The table function that reads the file, which the worker builds (`s3(…)`
 * with its credentials). `format` and, when given, `structure` are its format
 * and structure arguments; pass both through `clickHouseString` or as
 * parameters. Without a structure ClickHouse infers one.
 */
export type UploadSource = (read: {
  readonly format: CsvUploadFormat;
  readonly structure?: string;
}) => string;

/** One column of `describeUploadSql`'s result, in file order. */
export type InferredColumn = { readonly name: string; readonly type: string };

/** Why a column loads as text. */
export type TextReason =
  /** The inferred type isn't one discovery supports (Array, Map, Nothing…). */
  | "unsupported-type"
  /** A number written with a leading zero, such as a ZIP code or an ID: 00123. */
  | "leading-zero"
  /** A number written with a leading +, such as a phone number. */
  | "leading-plus"
  /** An integer past 2^53, which JavaScript and Float64 can't hold exactly. */
  | "big-integer"
  /** Dates like 03/04/2026 whose day and month order the file doesn't settle. */
  | "ambiguous-date"
  /** The whole file loads as text: the retry after a value didn't fit. */
  | "retry";

export type MappedColumn = {
  /** 1-based position in the file. ClickHouse reads it as `c<position>`. */
  readonly position: number;
  /** The header as written in the file; empty when it had none. Untrusted. */
  readonly source: string;
  /** The column's name in the table: safe, unique, lowercase. */
  readonly name: string;
  /** The column's type in the table. */
  readonly type: string;
  /** Whether values load as text rather than the inferred type. */
  readonly asText: boolean;
  readonly textReason?: TextReason;
  /**
   * Dates written month first (04/13/2026). The load reads them as text and
   * parses them month first; `best_effort` would read 03/04/2026 day first.
   */
  readonly monthFirst?: boolean;
  /**
   * Dates this file shows are written day first (13/04/2026). They load that
   * way without help; a table that reads its dates month first must refuse them.
   */
  readonly dayFirst?: boolean;
};

export type CsvTableMapping = {
  readonly table: string;
  readonly format: CsvUploadFormat;
  readonly columns: readonly MappedColumn[];
};

const TEXT = "Nullable(String)";

/**
 * The scalar types an upload keeps, exactly as ClickHouse infers them. Anything
 * else (Array, Map, Tuple, Nothing, JSON, a type this grammar doesn't know)
 * loads as text, so a column is never dropped and an unexpected type string
 * never reaches DDL.
 */
const KEPT_SCALAR =
  /^(?:U?Int(?:8|16|32|64|128|256)|Float(?:32|64)|Decimal(?:32|64|128|256)?\(\d{1,2}(?:,\s?\d{1,2})?\)|Bool|String|UUID|IPv4|IPv6|Date|Date32|DateTime(?:\('[A-Za-z0-9_/+-]+'\))?|DateTime64\(\d(?:,\s?'[A-Za-z0-9_/+-]+')?\))$/;
const NUMBER = /^Nullable\((?:U?Int\d+|Float\d+|Decimal)/;
const DATE = /^Nullable\((?:Date|DateTime)/;

/** The type an inferred column keeps, or text when it can't be kept as it is. */
export function uploadColumnType(inferred: string): { type: string; asText: boolean } {
  const trimmed = inferred.trim();
  const inner = /^Nullable\((.*)\)$/.exec(trimmed)?.[1]?.trim() ?? trimmed;
  if (KEPT_SCALAR.test(inner) && protocolTypeOf(inner) !== null) {
    return { type: `Nullable(${inner})`, asText: false };
  }
  return { type: TEXT, asText: true };
}

/**
 * The table a file loads into: named after the file, unique among
 * `existingTables`.
 *
 * TODO: this checks a listing that a concurrent upload can make stale.
 * `createUploadTableSql` has no `IF NOT EXISTS`, so a clash fails with
 * TABLE_ALREADY_EXISTS (code 57) instead of two files sharing a table; the
 * worker should then remap with the taken name added and create again.
 */
export function uploadTableName(filename: string, existingTables: Iterable<string>) {
  const base = filename
    .trim()
    .replace(/^.*[\\/]/, "")
    .replace(/\.gz$/i, "")
    .replace(/\.(?:csv|tsv|tab)$/i, "");
  const taken = new Set([...existingTables].map((table) => table.toLowerCase()));
  return uniqueIdentifier(uploadIdentifier(base, "upload", "t_"), taken);
}

const positional = (position: number) => `c${position}`;

/** `DESC` of the file: ClickHouse's inferred type for each column, by position. */
export function describeUploadSql(format: CsvUploadFormat, source: UploadSource) {
  return `DESC ${source({ format })} ${uploadSettingsSql(format)}`;
}

/**
 * The 1-based positions whose values `mapCsvUpload` checks as written: the
 * columns inferred as numbers or dates.
 */
export function samplePositions(columns: readonly InferredColumn[]) {
  return columns.flatMap((column, index) => {
    const { type, asText } = uploadColumnType(column.type);
    return !asText && (NUMBER.test(type) || DATE.test(type)) ? [index + 1] : [];
  });
}

/**
 * The first `UPLOAD_SAMPLE_ROWS` values of the sampled columns, as written
 * (every column read as text), or null when no column needs checking. Read
 * the result's rows as arrays (`JSONCompactEachRow`) and pass them to
 * `uploadSamples`.
 */
export function sampleUploadSql(
  format: CsvUploadFormat,
  columns: readonly InferredColumn[],
  source: UploadSource,
) {
  const positions = samplePositions(columns);
  if (positions.length === 0) return null;
  const structure = columns.map((_, index) => `${positional(index + 1)} ${TEXT}`).join(", ");
  return `SELECT ${positions.map(positional).join(", ")} FROM ${source({ format, structure })} LIMIT ${UPLOAD_SAMPLE_ROWS} ${uploadSettingsSql(format)}`;
}

/** `sampleUploadSql`'s rows as values by position. */
export function uploadSamples(
  columns: readonly InferredColumn[],
  rows: readonly (readonly (string | null)[])[],
): ReadonlyMap<number, readonly (string | null)[]> {
  return new Map(
    samplePositions(columns).map((position, index) => [
      position,
      rows.map((row) => row[index] ?? null),
    ]),
  );
}

const INTEGER = /^\s*[-+]?\d+\s*$/;
const NUMERIC_DATE = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}(?!\d)/;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Whether a column ClickHouse would load as a number or a date must load
 * differently, from its values as written.
 */
function checkWritten(
  type: string,
  values: readonly (string | null)[],
): { textReason?: TextReason; monthFirst?: true; dayFirst?: true } {
  const written = values.filter((value): value is string => value !== null && value.trim() !== "");
  if (NUMBER.test(type)) {
    if (written.some((value) => /^\s*\+/.test(value))) return { textReason: "leading-plus" };
    if (written.some((value) => /^\s*-?0\d/.test(value))) return { textReason: "leading-zero" };
    const big = written.some((value) => {
      if (!INTEGER.test(value)) return false;
      const n = BigInt(value.trim());
      return (n < 0n ? -n : n) > MAX_SAFE;
    });
    return big ? { textReason: "big-integer" } : {};
  }
  if (DATE.test(type)) {
    let dayFirst = false;
    let monthFirst = false;
    let numeric = false;
    for (const value of written) {
      const match = NUMERIC_DATE.exec(value);
      if (!match) continue;
      numeric = true;
      if (Number(match[1]) > 12) dayFirst = true;
      if (Number(match[2]) > 12) monthFirst = true;
    }
    if (!numeric) return {};
    // Day first is how they load anyway; it is recorded for `mapUploadIntoTable`.
    if (dayFirst && !monthFirst) return { dayFirst: true };
    if (monthFirst && !dayFirst) return { monthFirst: true };
    return { textReason: "ambiguous-date" };
  }
  return {};
}

/**
 * The whole mapping for one file: the header names the columns ClickHouse
 * inferred, by position. `samples` (from `uploadSamples`) holds the values as
 * written for the columns `samplePositions` lists:
 *
 * - numbers written with a leading zero or `+`, or integers past 2^53, load
 *   as text, so 00123 doesn't become 123;
 * - numeric dates (03/04/2026) keep their type when some day is past 12, and
 *   load month first when some month position is past 12 (04/13/2026);
 *   when neither or both, the order is unknown and they load as text.
 *
 * `asText` loads every column as text: the retry after a value didn't fit
 * the inferred type.
 */
export function mapCsvUpload(input: {
  readonly filename: string;
  readonly header: readonly string[];
  readonly columns: readonly InferredColumn[];
  readonly samples?: ReadonlyMap<number, readonly (string | null)[]>;
  readonly existingTables?: Iterable<string>;
  readonly asText?: boolean;
}): CsvTableMapping {
  const format = uploadFormatFor(input.filename);
  if (!format) {
    throw new CsvMappingError(
      "unsupported-format",
      "Upload a .csv or .tsv file with a header row.",
    );
  }
  if (input.columns.length === 0) {
    throw new CsvMappingError("no-columns", "The file has no columns.");
  }
  if (input.columns.length > MAX_UPLOAD_COLUMNS) {
    throw new CsvMappingError(
      "too-many-columns",
      `The file has ${input.columns.length} columns; the limit is ${MAX_UPLOAD_COLUMNS}.`,
    );
  }
  const taken = new Set<string>();
  const columns = input.columns.map((column, index): MappedColumn => {
    const position = index + 1;
    const source = input.header[index] ?? "";
    const name = uniqueIdentifier(uploadIdentifier(source, `column_${position}`), taken);
    taken.add(name);
    if (input.asText) {
      return { position, source, name, type: TEXT, asText: true, textReason: "retry" };
    }
    const kept = uploadColumnType(column.type);
    if (kept.asText) {
      return { position, source, name, type: TEXT, asText: true, textReason: "unsupported-type" };
    }
    const check = checkWritten(kept.type, input.samples?.get(position) ?? []);
    if (check.textReason) {
      return { position, source, name, type: TEXT, asText: true, textReason: check.textReason };
    }
    return { position, source, name, type: kept.type, asText: false, ...check };
  });
  return { table: uploadTableName(input.filename, input.existingTables ?? []), format, columns };
}

/** How a table's date column reads `03/04/2026`; see `uploadDateOrder`. */
export type UploadDateOrder = "dayFirst" | "monthFirst" | "none";

/** One column of a table an earlier upload created, as its upload row recorded it. */
export type UploadTableColumn = {
  readonly name: string;
  readonly type: string;
  readonly asText: boolean;
  readonly monthFirst?: boolean;
  /**
   * The date order the table settled when it was created. Absent on
   * tables uploaded earlier, which didn't record it: their month-first columns
   * look day first, so an append can't rely on it.
   */
  readonly dateOrder?: UploadDateOrder;
};

/**
 * The date order to record for a column a new table creates: `none` when the
 * file's dates showed no order (ISO, or no numeric dates). Undefined for
 * columns that aren't typed dates.
 */
export function uploadDateOrder(column: MappedColumn): UploadDateOrder | undefined {
  if (column.asText || !DATE.test(column.type)) return undefined;
  if (column.monthFirst) return "monthFirst";
  return column.dayFirst ? "dayFirst" : "none";
}

function quotedList(names: readonly string[]) {
  return names.map((name) => `"${name}"`).join(", ");
}

/**
 * The mapping that loads a file into a table an earlier upload created, for
 * appending to it or replacing its rows: the file's columns matched to the
 * table's by name (in any order) and read with the table's types, never the
 * file's own. `file` is `mapCsvUpload`'s mapping of the new file.
 *
 * Refuses a file whose columns differ from the table's, and one whose values
 * a typed column would change: a ZIP code like 00123 going into a number
 * column, or dates whose day and month order disagree with the table's.
 */
export function mapUploadIntoTable(input: {
  readonly file: CsvTableMapping;
  readonly table: string;
  readonly columns: readonly UploadTableColumn[];
}): CsvTableMapping {
  const byName = new Map(input.file.columns.map((column) => [column.name, column]));
  const mismatch = uploadStructureMismatch(
    input.file.columns.map((column) => column.name),
    input.columns.map((column) => column.name),
  );
  if (mismatch) {
    const parts = [
      mismatch.missing.length ? `it has no ${quotedList(mismatch.missing)}` : "",
      mismatch.extra.length ? `it adds ${quotedList(mismatch.extra)}` : "",
    ].filter(Boolean);
    throw new CsvMappingError(
      "structure-mismatch",
      `This file's columns don't match table ${input.table}${parts.length ? `: ${parts.join(" and ")}` : ""}. Upload it as a new table instead.`,
    );
  }
  const columns = input.columns.map((target): MappedColumn => {
    const read = byName.get(target.name)!;
    const typed = !target.asText;
    const date = typed && DATE.test(target.type);
    // An older table recorded no order (its month-first columns
    // look day first), so only the file's own order can be trusted.
    const order: UploadDateOrder | "unknown" = !date
      ? "none"
      : target.monthFirst
        ? "monthFirst"
        : (target.dateOrder ?? "unknown");
    if (date && order === "unknown" && read.textReason === "ambiguous-date") {
      throw new CsvMappingError(
        "type-mismatch",
        `Column "${target.name}" has dates whose day and month order this file doesn't settle, and table ${input.table} was uploaded before hypequery recorded its order. Upload it as a new table instead.`,
      );
    }
    // Dates this file alone can't order are read in the order the table settled.
    const settled = date && read.textReason === "ambiguous-date";
    if (
      typed &&
      !settled &&
      read.asText &&
      read.textReason &&
      WRITTEN_REASONS.has(read.textReason)
    ) {
      throw new CsvMappingError(
        "type-mismatch",
        `Column "${target.name}" ${TYPE_MISMATCH_COPY[read.textReason]} Upload it as a new table instead.`,
      );
    }
    if (date && read.dayFirst && target.monthFirst) {
      // The month-first parser reads 13/04 correctly (no month 13) and swaps
      // every date it can, such as 05/06: no error, the right count, wrong dates.
      throw new CsvMappingError(
        "type-mismatch",
        `Column "${target.name}" has day-first dates, but table ${input.table} reads them month first. Upload it as a new table instead.`,
      );
    }
    if (date && read.monthFirst && order !== "monthFirst" && order !== "unknown") {
      throw new CsvMappingError(
        "type-mismatch",
        `Column "${target.name}" has month-first dates, but table ${input.table} reads them day first. Upload it as a new table instead.`,
      );
    }
    return {
      position: read.position,
      source: read.source,
      name: target.name,
      type: target.type,
      asText: target.asText,
      ...(date && (order === "monthFirst" || (order === "unknown" && read.monthFirst))
        ? { monthFirst: true }
        : {}),
    };
  });
  return { table: input.table, format: input.file.format, columns };
}

/** Text reasons that mean the values as written would change in a typed column. */
const WRITTEN_REASONS: ReadonlySet<TextReason> = new Set([
  "leading-zero",
  "leading-plus",
  "big-integer",
  "ambiguous-date",
]);

const TYPE_MISMATCH_COPY: Partial<Record<TextReason, string>> = {
  "leading-zero": "has values starting with a zero, which its number column would drop.",
  "leading-plus": "has values starting with a +, which its number column would drop.",
  "big-integer": "has numbers too large for its number column to hold exactly.",
  "ambiguous-date": "has dates whose day and month order this file doesn't settle.",
};

function safeName(name: string) {
  if (!SAFE_IDENTIFIER.test(name)) throw new Error(`Unsafe identifier: ${name}`);
  return `\`${name}\``;
}

/** A single-quoted ClickHouse string literal. */
export function clickHouseString(value: string) {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/**
 * The structure the load reads the file with: every column by position, with
 * the mapping's type, so the load reads exactly what was reviewed and never
 * re-infers. Month-first dates are read as text and parsed in the load.
 */
export function uploadReadStructure(mapping: CsvTableMapping) {
  // In file order: ClickHouse assigns a structure's columns by position, not
  // by name, and an append's columns are in its table's order.
  return [...mapping.columns]
    .sort((a, b) => a.position - b.position)
    .map((column) => `${positional(column.position)} ${column.monthFirst ? TEXT : column.type}`)
    .join(", ");
}

/**
 * `CREATE TABLE` for the mapping, in the project's database. `comment` marks
 * a staging table with the job that built it, so a retry can tell whether
 * the swap already happened.
 */
export function createUploadTableSql(
  database: string,
  mapping: CsvTableMapping,
  options: { readonly comment?: string } = {},
) {
  const columns = mapping.columns.map((column) => `${safeName(column.name)} ${column.type}`);
  const comment =
    options.comment === undefined ? "" : ` COMMENT ${clickHouseString(options.comment)}`;
  return `CREATE TABLE ${safeName(database)}.${safeName(mapping.table)} (${columns.join(", ")}) ENGINE = MergeTree ORDER BY tuple()${comment}`;
}

/**
 * `INSERT … SELECT` from the file, read with the mapping's structure
 * (`uploadReadStructure`) and settings. A month-first date that doesn't parse
 * fails the load, as any value that doesn't fit its type does.
 */
export function insertUploadSql(database: string, mapping: CsvTableMapping, source: UploadSource) {
  const targets = mapping.columns.map((column) => safeName(column.name)).join(", ");
  const values = mapping.columns
    .map((column) => {
      const read = positional(column.position);
      if (!column.monthFirst) return read;
      // `if` short-circuits, so NULL cells never reach the parser.
      return `CAST(if(${read} IS NULL, NULL, parseDateTime64BestEffortUS(assumeNotNull(${read}), 9)), ${clickHouseString(column.type)})`;
    })
    .join(", ");
  const structure = uploadReadStructure(mapping);
  return `INSERT INTO ${safeName(database)}.${safeName(mapping.table)} (${targets}) SELECT ${values} FROM ${source({ format: mapping.format, structure })} ${uploadSettingsSql(mapping.format)}`;
}
