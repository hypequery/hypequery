/**
 * The pure part of how an uploaded file is named (decision 0023): the header
 * row, column and table identifiers, and whether two files have the same
 * columns. It imports nothing, so the browser can name a file's columns
 * exactly as the ingest worker will. `csv-mapping` re-exports all of it.
 */

/** The formats an upload may have, by extension. Both need a header row. */
export type CsvUploadFormat = "CSV" | "TSV";

/** Long enough for real headers; short enough for paths and error messages. */
export const MAX_UPLOAD_IDENTIFIER_LENGTH = 63;

export class CsvMappingError extends Error {
  constructor(
    readonly code:
      | "unsupported-format"
      | "no-header"
      | "no-columns"
      | "too-many-columns"
      | "structure-mismatch"
      | "type-mismatch",
    message: string,
  ) {
    super(message);
    this.name = "CsvMappingError";
  }
}

/**
 * The header row: the first record of `text`, the start of the file. CSV
 * fields may be quoted, with `""` for a quote and line breaks inside quotes;
 * TSV fields use backslash escapes. A byte order mark is dropped. Throws when
 * `text` ends before the header row does.
 */
export function parseUploadHeader(text: string, format: CsvUploadFormat): string[] {
  const input = text.replace(/^\uFEFF/, "");
  if (format === "TSV") {
    const end = input.search(/\r?\n/);
    if (end < 0) throw noHeader();
    return input
      .slice(0, end)
      .split("\t")
      .map((field) => field.replace(/\\(.)/g, (_, c: string) => TSV_ESCAPES[c] ?? c));
  }
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (input[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === ",") {
      fields.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      fields.push(field);
      return fields;
    } else field += char;
  }
  throw noHeader();
}

const TSV_ESCAPES: Record<string, string> = {
  t: "\t",
  n: "\n",
  r: "\r",
  "0": "\0",
  b: "\b",
  f: "\f",
};

function noHeader() {
  return new CsvMappingError("no-header", "The file needs a header row and at least one row.");
}

/**
 * A header or file name as a safe identifier: accents dropped, lowercase,
 * every other run of characters becomes `_`. Names that start with a digit get
 * a prefix; names with nothing usable fall back.
 */
export function uploadIdentifier(raw: string, fallback: string, digitPrefix = "c_") {
  const words = raw
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const name = !words ? fallback : /^[0-9]/.test(words) ? `${digitPrefix}${words}` : words;
  return name.slice(0, MAX_UPLOAD_IDENTIFIER_LENGTH).replace(/_+$/, "") || fallback;
}

/** `name`, or `name_2`, `name_3`… whichever is free, still within the length cap. */
export function uniqueIdentifier(name: string, taken: ReadonlySet<string>) {
  if (!taken.has(name)) return name;
  for (let n = 2; ; n += 1) {
    const suffix = `_${n}`;
    const candidate = `${name.slice(0, MAX_UPLOAD_IDENTIFIER_LENGTH - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * The format a file is read as, from its name; null for anything else.
 * Compressed files (`.gz`) are refused: the worker reads the object's first
 * bytes as text to map its header, and loads it as plain CSV or TSV.
 */
export function uploadFormatFor(filename: string): CsvUploadFormat | null {
  const name = filename.trim().toLowerCase();
  if (name.endsWith(".csv")) return "CSV";
  if (name.endsWith(".tsv") || name.endsWith(".tab")) return "TSV";
  return null;
}

/**
 * The table columns a header row becomes, named exactly as `mapCsvUpload`
 * names them. The browser uses it to spot a file shaped like a table it
 * already uploaded.
 */
export function uploadColumnNames(header: readonly string[]): string[] {
  const taken = new Set<string>();
  return header.map((source, index) => {
    const name = uniqueIdentifier(uploadIdentifier(source, `column_${index + 1}`), taken);
    taken.add(name);
    return name;
  });
}

/** The columns a file lacks, and has beyond, an existing table's; null when they match. */
export function uploadStructureMismatch(
  fileColumns: readonly string[],
  tableColumns: readonly string[],
): { readonly missing: string[]; readonly extra: string[] } | null {
  const file = new Set(fileColumns);
  const table = new Set(tableColumns);
  const missing = tableColumns.filter((name) => !file.has(name));
  const extra = fileColumns.filter((name) => !table.has(name));
  return missing.length || extra.length || fileColumns.length !== tableColumns.length
    ? { missing, extra }
    : null;
}
