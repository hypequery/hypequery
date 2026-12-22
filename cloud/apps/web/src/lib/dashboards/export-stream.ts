import { crc32, createDeflateRaw } from "node:zlib";
import {
  csvLine,
  EXCEL_MAX_COLUMNS,
  EXCEL_MAX_ROWS,
  SHEET_TAIL,
  sheetHead,
  sheetLayout,
  sheetRow,
  sheetTabName,
  workbookParts,
  ZIP_DEFLATED,
  ZIP_FLAG_DESCRIPTOR,
  ZIP_FLAG_UTF8,
  ZIP_STORED,
  zipEnd,
  zipLocalHeader,
  zipU32,
  type ExportColumn,
  type ExportFormat,
  type ZipEntry,
} from "@hypequery/embed/internal/charts";

/**
 * Downloads of a tile's or answer's full result, built on the server and
 * streamed (plans/dashboards-at-scale.md). A download is everything
 * the query returns, not what the chart draws, up to `MAX_EXPORT_ROWS`.
 *
 * The file is made as it is read: each read asks the gateway for the next
 * page, writes it as CSV or as part of an XLSX, and hands the bytes on, so
 * the server never holds the whole file and a slow reader slows the queries.
 *
 * - CSV is RFC 4180 with a byte-order mark, so Excel reads it as UTF-8.
 * - XLSX is a real workbook: a ZIP written as it goes, the sheet deflated
 *   with its sizes in a trailing data descriptor, the small parts after it.
 *
 * When rows were left out (the cap, or an XLSX reaching the most a plain ZIP
 * holds), `done` says so; an XLSX also carries an "About" sheet saying so.
 *
 * Cells, rows and the workbook's parts are the SDK's
 * (`@hypequery/embed/internal/charts`), so a server download and a chart's own
 * download read the same; paging, deflating and the streamed ZIP are here.
 *
 * Needs the Node.js runtime (`node:zlib`), not the edge.
 */

export {
  csvField,
  exportFilename,
  type ExportColumn,
  type ExportFormat,
} from "@hypequery/embed/internal/charts";

/** The most rows a download holds (Excel's own limit is 1,048,576). */
export const MAX_EXPORT_ROWS = 1_000_000;
/** The most rows the gateway returns per query. */
export const EXPORT_PAGE_ROWS = 10_000;
/**
 * The most bytes the XLSX sheet may hold before deflating: under the 4 GiB a
 * plain ZIP records, so no ZIP64 is needed. 1M rows of 20 typical columns
 * come to about 1.5 GB.
 */
export const MAX_SHEET_BYTES = 4_000_000_000;

export type ExportRow = Readonly<Record<string, unknown>>;

/** One page of the result, `limit` rows from `offset`. A page shorter than `limit` is the last. */
export type ExportFetch = (
  offset: number,
  limit: number,
) => Promise<{ readonly rows: readonly ExportRow[] }>;

export type ExportSummary = {
  /** Data rows written, the header not counted. */
  readonly rows: number;
  /** Whether the result had rows the file leaves out. */
  readonly truncated: boolean;
};

export type ExportInput = {
  readonly format: ExportFormat;
  readonly columns: readonly ExportColumn[];
  readonly fetchPage: ExportFetch;
  /** Defaults to `MAX_EXPORT_ROWS`. */
  readonly maxRows?: number;
  /** Rows per query; at most (and by default) `EXPORT_PAGE_ROWS`. */
  readonly pageRows?: number;
  /** The XLSX sheet's tab name. */
  readonly sheetName?: string;
  /** What the XLSX "About" sheet says when no rows were left out, e.g. partial calculations. */
  readonly note?: string;
  /** Defaults to `MAX_SHEET_BYTES`; smaller only in tests. */
  readonly maxSheetBytes?: number;
  readonly signal?: AbortSignal;
};

export type ExportStream = {
  /** The file. The first chunk carries the header and the first page. */
  readonly stream: ReadableStream<Uint8Array>;
  readonly contentType: string;
  readonly extension: ExportFormat;
  /**
   * Settles when the stream does: what was written, for the audit log and
   * metering. Rejects if the stream fails or is cancelled.
   */
  readonly done: Promise<ExportSummary>;
};

const CONTENT_TYPES: Readonly<Record<ExportFormat, string>> = {
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

const encoder = new TextEncoder();

/** A download of the result `fetchPage` pages through, made as it is read. */
export function exportStream(input: ExportInput): ExportStream {
  const pageRows = Math.max(
    1,
    Math.min(Math.floor(input.pageRows ?? EXPORT_PAGE_ROWS), EXPORT_PAGE_ROWS),
  );
  const maxRows = Math.max(
    0,
    Math.min(
      Math.floor(input.maxRows ?? MAX_EXPORT_ROWS),
      input.format === "xlsx" ? EXCEL_MAX_ROWS - 1 : Number.POSITIVE_INFINITY,
    ),
  );
  const writer =
    input.format === "csv"
      ? csvWriter(input.columns)
      : xlsxWriter(
          input.columns,
          input.sheetName,
          input.maxSheetBytes ?? MAX_SHEET_BYTES,
          input.note,
        );
  const pager = pagerOf(input.fetchPage, maxRows, pageRows, input.signal);

  let settle!: { resolve: (summary: ExportSummary) => void; reject: (reason: unknown) => void };
  const done = new Promise<ExportSummary>((resolve, reject) => (settle = { resolve, reject }));
  // A caller that doesn't wait on the summary shouldn't see an unhandled rejection.
  done.catch(() => {});

  let started = false;
  let finished = false;
  let written = 0;

  /** The next bytes to send: at least one page's worth, or the end of the file. */
  async function nextChunk() {
    const out: Uint8Array[] = [];
    if (!started) {
      started = true;
      await writer.start(out);
    }
    // A deflated page can come out empty; keep going until there is something to send.
    do {
      const page = await pager.next();
      const accepted = page ? await writer.write(page, out) : 0;
      written += accepted;
      const full = page !== null && accepted < page.length;
      if (page === null || full) {
        const summary = { rows: written, truncated: full || pager.truncated };
        await writer.finish(summary, out);
        finished = true;
        settle.resolve(summary);
      }
    } while (!finished && out.every((chunk) => chunk.length === 0));
    return concat(out);
  }

  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const chunk = await nextChunk();
          if (chunk.length) controller.enqueue(chunk);
          if (finished) controller.close();
        } catch (error) {
          writer.abort();
          settle.reject(error);
          controller.error(error);
        }
      },
      cancel(reason) {
        writer.abort();
        settle.reject(reason ?? new Error("The download was cancelled."));
      },
    },
    // Nothing is fetched ahead of a read.
    { highWaterMark: 0 },
  );

  return { stream, contentType: CONTENT_TYPES[input.format], extension: input.format, done };
}

// ---------------------------------------------------------------------------
// Paging

/** Pages through the result in order, one query per call, up to `maxRows`. */
function pagerOf(fetchPage: ExportFetch, maxRows: number, pageRows: number, signal?: AbortSignal) {
  let offset = 0;
  let ended = false;
  let truncated = false;
  return {
    /** Whether the result had more rows than `maxRows`. */
    get truncated() {
      return truncated;
    },
    /** The next page, or null once the result or the cap is reached. */
    async next(): Promise<readonly ExportRow[] | null> {
      if (ended) return null;
      signal?.throwIfAborted();
      const remaining = maxRows - offset;
      // One row past the cap, so a result of exactly `maxRows` reads as whole.
      const limit = Math.min(pageRows, remaining + 1);
      const { rows: fetched } = await fetchPage(offset, limit);
      signal?.throwIfAborted();
      const rows = fetched.length > limit ? fetched.slice(0, limit) : fetched;
      if (rows.length > remaining) truncated = true;
      if (rows.length > remaining || rows.length < limit) ended = true;
      const kept = rows.length > remaining ? rows.slice(0, remaining) : rows;
      offset += kept.length;
      if (!kept.length) {
        ended = true;
        return null;
      }
      return kept;
    },
  };
}

// ---------------------------------------------------------------------------
// Writers

type FileWriter = {
  /** Writes the file's opening: the header row. */
  start(out: Uint8Array[]): Promise<void>;
  /** Writes rows; returns how many fit, fewer only when the file is full. */
  write(rows: readonly ExportRow[], out: Uint8Array[]): Promise<number>;
  finish(summary: ExportSummary, out: Uint8Array[]): Promise<void>;
  /** Frees what the writer holds after a failure or a cancel. */
  abort(): void;
};

function csvWriter(columns: readonly ExportColumn[]): FileWriter {
  return {
    async start(out) {
      out.push(encoder.encode(`\uFEFF${csvLine(columns.map((column) => column.label))}`));
    },
    async write(rows, out) {
      out.push(
        encoder.encode(
          rows.map((row) => csvLine(columns.map((column) => row[column.field]))).join(""),
        ),
      );
      return rows.length;
    },
    async finish() {},
    abort() {},
  };
}

function xlsxWriter(
  columns: readonly ExportColumn[],
  sheetName: string | undefined,
  maxSheetBytes: number,
  fileNote?: string,
): FileWriter {
  if (columns.length > EXCEL_MAX_COLUMNS)
    throw new Error(
      `A spreadsheet holds at most ${EXCEL_MAX_COLUMNS.toLocaleString("en-US")} columns.`,
    );
  const tabName = sheetTabName(sheetName);
  const layout = sheetLayout(columns);
  const zip = zipWriter();
  const sheet = zip.deflated("xl/worksheets/sheet1.xml");
  const budget = maxSheetBytes - SHEET_TAIL.length;
  let sheetBytes = 0;
  let rowsWritten = 0;

  return {
    async start(out) {
      const head = encoder.encode(sheetHead(layout));
      sheetBytes += head.length;
      out.push(sheet.header, ...(await sheet.write(head)));
    },
    async write(rows, out) {
      const lines = rows.map((row, index) => sheetRow(layout, row, rowsWritten + index + 2));
      let bytes = encoder.encode(lines.join(""));
      let accepted = rows.length;
      if (sheetBytes + bytes.length > budget) {
        // Only the rows that fit under the plain-ZIP size.
        let size = sheetBytes;
        accepted = 0;
        while (accepted < lines.length) {
          const next = Buffer.byteLength(lines[accepted]!);
          if (size + next > budget) break;
          size += next;
          accepted += 1;
        }
        bytes = encoder.encode(lines.slice(0, accepted).join(""));
      }
      sheetBytes += bytes.length;
      rowsWritten += accepted;
      if (bytes.length) out.push(...(await sheet.write(bytes)));
      return accepted;
    },
    async finish(summary, out) {
      out.push(...(await sheet.write(encoder.encode(SHEET_TAIL))), ...(await sheet.close()));
      const count = summary.rows.toLocaleString("en-US");
      const note = summary.truncated
        ? `This download holds the first ${count} rows of the result, the most one file takes. The result has more.`
        : (fileNote ?? null);
      for (const part of workbookParts(tabName, layout.stylesXml, note))
        out.push(...zip.stored(part.name, part.data));
      out.push(zip.end());
    },
    abort() {
      sheet.abort();
    },
  };
}

// ---------------------------------------------------------------------------
// ZIP, written as it goes

/** A ZIP written front to back: each call returns the bytes to send next. */
function zipWriter() {
  const entries: ZipEntry[] = [];
  let offset = 0;
  const sent = (chunk: Uint8Array) => {
    offset += chunk.length;
    return chunk;
  };

  return {
    /** A small file, stored whole. */
    stored(path: string, text: string) {
      const data = encoder.encode(text);
      const entry = {
        name: encoder.encode(path),
        flags: ZIP_FLAG_UTF8,
        method: ZIP_STORED,
        crc: crc32(data),
        compressedSize: data.length,
        size: data.length,
        offset,
      };
      entries.push(entry);
      return [sent(zipLocalHeader(entry)), sent(data)];
    },

    /** A large file, deflated as it is written; its CRC and sizes come after it. */
    deflated(path: string) {
      const name = encoder.encode(path);
      const start = offset;
      const deflate = createDeflateRaw({ level: 6 });
      const output: Uint8Array[] = [];
      deflate.on("data", (chunk: Buffer) => output.push(chunk));
      let crc = 0;
      let size = 0;
      let compressedSize = 0;
      /** What the deflater has produced so far. */
      const take = () => {
        const chunks = output.splice(0);
        for (const chunk of chunks) compressedSize += chunk.length;
        return chunks.map(sent);
      };
      const header = sent(
        zipLocalHeader({
          name,
          flags: ZIP_FLAG_UTF8 | ZIP_FLAG_DESCRIPTOR,
          method: ZIP_DEFLATED,
          crc: 0,
          compressedSize: 0,
          size: 0,
        }),
      );
      return {
        header,
        async write(bytes: Uint8Array) {
          crc = crc32(bytes, crc);
          size += bytes.length;
          await new Promise<void>((resolve, reject) =>
            deflate.write(bytes, (error) => (error ? reject(error) : resolve())),
          );
          return take();
        },
        async close() {
          await new Promise<void>((resolve, reject) => {
            deflate.once("end", resolve);
            deflate.once("error", reject);
            deflate.end();
          });
          const chunks = take();
          const descriptor = new DataView(new ArrayBuffer(16));
          descriptor.setUint32(0, 0x08074b50, true);
          descriptor.setUint32(4, crc, true);
          descriptor.setUint32(8, zipU32(compressedSize), true);
          descriptor.setUint32(12, zipU32(size), true);
          entries.push({
            name,
            flags: ZIP_FLAG_UTF8 | ZIP_FLAG_DESCRIPTOR,
            method: ZIP_DEFLATED,
            crc,
            compressedSize,
            size,
            offset: start,
          });
          return [...chunks, sent(new Uint8Array(descriptor.buffer))];
        },
        abort() {
          deflate.destroy();
        },
      };
    },

    /** The central directory and its end record. */
    end() {
      return sent(zipEnd(entries, offset));
    },
  };
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  return Buffer.concat(chunks);
}
