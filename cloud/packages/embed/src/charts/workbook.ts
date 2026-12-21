import type { ValueFormat } from "./types";

/**
 * The CSV and XLSX encoding every download shares, with no React
 * and no Node: cells, rows, the workbook's parts and ZIP headers. The app's
 * server streams a deflated workbook a page at a time
 * (`apps/web/src/lib/dashboards/export-stream.ts`); the SDK zips what a chart
 * shows in the browser (`ui/charts/export.ts`). Both write cells here, so a
 * value reads the same in either file.
 */

/** Rows in a sheet, the header included, and columns, as Excel takes them. */
export const EXCEL_MAX_ROWS = 1_048_576;
export const EXCEL_MAX_COLUMNS = 16_384;
/** The most characters an Excel cell holds; longer text makes the file "need repair". */
export const EXCEL_MAX_CELL_TEXT = 32_767;

export type ExportFormat = "csv" | "xlsx";

export type ExportColumn = {
  readonly field: string;
  readonly label: string;
  /** How an XLSX shows the column's numbers; the values stay exact. CSV ignores it. */
  readonly format?: ValueFormat;
};

/** A safe file name from a title: "Revenue by region" → "revenue-by-region.csv", "Café" → "cafe". */
export function exportFilename(title: string, extension: string) {
  const base = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return `${base || "export"}.${extension}`;
}

// ---------------------------------------------------------------------------
// Cells

/** A value as plain text: empty for nothing, JSON for objects, ISO for dates. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean")
    return String(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  try {
    return (
      JSON.stringify(value, (_, item: unknown) =>
        typeof item === "bigint" ? item.toString() : item,
      ) ?? ""
    );
  } catch {
    return String(value);
  }
}

/** Text a spreadsheet would run as a formula. */
const FORMULA_START = /^[=+\-@\t\r]/;
/** Text that is just a number ("-12.5", "1e6"): safe, and must stay as it is. */
const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/**
 * One RFC 4180 CSV field. Text that starts like a formula ("=…", "+…", "-…",
 * "@…") gets a leading apostrophe so a spreadsheet shows it rather than runs
 * it; numbers, and text that is only a number, are left alone.
 */
export function csvField(value: unknown) {
  let text = cellText(value);
  if (typeof value === "string" && FORMULA_START.test(text) && !PLAIN_NUMBER.test(text))
    text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** One CSV record, its line break included. */
export const csvLine = (cells: readonly unknown[]) => `${cells.map(csvField).join(",")}\r\n`;

/** Text that reads as a number Excel holds exactly: no leading zeros (IDs, zip codes), at most 15 digits. */
const EXACT_NUMBER = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/;

/** The value as an XLSX number, or null when it should stay text. */
export function sheetNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint")
    return value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
      ? Number(value)
      : null;
  if (typeof value !== "string" || !EXACT_NUMBER.test(value)) return null;
  const digits = value
    .replace(/[eE].*$/, "")
    .replace(/\D/g, "")
    .replace(/^0+/, "");
  if (digits.length > 15) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

// Characters XML 1.0 can't carry at all, and the ones it must escape.
const XML_ILLEGAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;
const XML_SPECIAL = /[&<>"\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;

/** Text safe inside an XML element or attribute. */
export function xmlText(value: string) {
  if (!XML_SPECIAL.test(value)) return value;
  return value
    .replace(XML_ILLEGAL, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** "A", "B", … "Z", "AA", … for a 0-based column. */
export function sheetColumnName(index: number) {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

/** An inline-string cell, so the workbook needs no shared-strings table. */
export function textCell(ref: string, text: string, style = "") {
  const body = xmlText(
    text.length > EXCEL_MAX_CELL_TEXT ? text.slice(0, EXCEL_MAX_CELL_TEXT) : text,
  );
  if (!body) return "";
  const space = /^\s|\s$/.test(body) ? ' xml:space="preserve"' : "";
  return `<c r="${ref}" t="inlineStr"${style}><is><t${space}>${body}</t></is></c>`;
}

/** A value's cell: a number when Excel holds it exactly, a boolean, or text. */
export function sheetCell(ref: string, value: unknown, numberStyle: string) {
  if (value === null || value === undefined) return "";
  const number = sheetNumber(value);
  if (number !== null) return `<c r="${ref}"${numberStyle}><v>${number}</v></c>`;
  if (typeof value === "boolean") return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
  return textCell(ref, cellText(value));
}

// ---------------------------------------------------------------------------
// Workbook

const SPREADSHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELATIONSHIP_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
/** The end of a sheet `sheetHead` opened. */
export const SHEET_TAIL = "</sheetData></worksheet>";

/** A sheet tab name Excel accepts: no `\ / ? * [ ] :`, at most 31 characters. */
export function sheetTabName(name: string | undefined) {
  const clean = (name ?? "")
    .replace(/[\\/?*[\]:\u0000-\u001f]/g, " ")
    .replace(/^'+|'+$/g, "")
    .trim()
    .slice(0, 31)
    .trim();
  // "History" is reserved by Excel.
  return !clean || clean.toLowerCase() === "history" ? "Data" : clean;
}

/** The Excel number format code for a value format, or null for General. */
export function numberFormatCode(format: ValueFormat | undefined): string | null {
  if (!format) return null;
  const fraction = (digits: number) => (digits > 0 ? `.${"0".repeat(digits)}` : "");
  if (format.kind === "percent") return `0${fraction(format.decimals ?? 1)}%`;
  if (format.kind === "currency") {
    const symbol = format.currency ? currencySymbol(format.currency) : "";
    const number = `#,##0${fraction(format.decimals ?? 2)}`;
    return symbol ? `"${symbol.replace(/"/g, "")}"${number}` : number;
  }
  return format.decimals === undefined ? null : `#,##0${fraction(format.decimals)}`;
}

function currencySymbol(currency: string) {
  try {
    return (
      new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "narrowSymbol" })
        .formatToParts(0)
        .find((part) => part.type === "currency")?.value ?? currency
    );
  } catch {
    return currency;
  }
}

/** The workbook's styles: plain, a bold header, then one per number format the columns use. */
export function stylesOf(columns: readonly ExportColumn[]) {
  const codes: string[] = [];
  const columnStyles = columns.map((column) => {
    const code = numberFormatCode(column.format);
    if (code === null) return "";
    let index = codes.indexOf(code);
    if (index < 0) index = codes.push(code) - 1;
    return ` s="${index + 2}"`;
  });
  const numFmts = codes.length
    ? `<numFmts count="${codes.length}">${codes
        .map((code, index) => `<numFmt numFmtId="${164 + index}" formatCode="${xmlText(code)}"/>`)
        .join("")}</numFmts>`
    : "";
  const formatXfs = codes
    .map(
      (_, index) =>
        `<xf numFmtId="${164 + index}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`,
    )
    .join("");
  const xml =
    `${XML_DECLARATION}<styleSheet xmlns="${SPREADSHEET_NS}">${numFmts}` +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${2 + codes.length}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>${formatXfs}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  return { columnStyles, xml };
}

/** A sheet's columns as written: cell refs and number styles. */
export function sheetLayout(columns: readonly ExportColumn[]) {
  const styles = stylesOf(columns);
  return {
    columns,
    refs: columns.map((_, index) => sheetColumnName(index)),
    columnStyles: styles.columnStyles,
    stylesXml: styles.xml,
  };
}

export type SheetLayout = ReturnType<typeof sheetLayout>;

/** The sheet's opening: a frozen header row of bold labels, columns sized to them. */
export function sheetHead(layout: SheetLayout) {
  const widths = layout.columns
    .map((column, index) => {
      const width = Math.min(50, Math.max(10, column.label.length + 2));
      return `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`;
    })
    .join("");
  return (
    `${XML_DECLARATION}<worksheet xmlns="${SPREADSHEET_NS}">` +
    // The header row stays in view while scrolling.
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    `${widths ? `<cols>${widths}</cols>` : ""}<sheetData>` +
    `<row r="1">${layout.columns.map((column, index) => textCell(`${layout.refs[index]}1`, column.label, ' s="1"')).join("")}</row>`
  );
}

/** One data row of the sheet, at 1-based row `at`. */
export function sheetRow(layout: SheetLayout, row: Readonly<Record<string, unknown>>, at: number) {
  let cells = "";
  for (let index = 0; index < layout.columns.length; index += 1)
    cells += sheetCell(
      `${layout.refs[index]}${at}`,
      row[layout.columns[index]!.field],
      layout.columnStyles[index]!,
    );
  return `<row r="${at}">${cells}</row>`;
}

/** The workbook's small parts, written once the sheet is done; an "About" sheet when rows were left out. */
export function workbookParts(sheetName: string, styles: string, note: string | null) {
  const sheets = [{ name: sheetName, path: "worksheets/sheet1.xml" }];
  if (note)
    sheets.push({
      name: sheetName === "About" ? "About this file" : "About",
      path: "worksheets/sheet2.xml",
    });
  const parts: { name: string; data: string }[] = [
    {
      name: "[Content_Types].xml",
      data:
        `${XML_DECLARATION}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        sheets
          .map(
            (sheet) =>
              `<Override PartName="/xl/${sheet.path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
          )
          .join("") +
        "</Types>",
    },
    {
      name: "_rels/.rels",
      data: `${XML_DECLARATION}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELATIONSHIP_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      data: `${XML_DECLARATION}<workbook xmlns="${SPREADSHEET_NS}" xmlns:r="${RELATIONSHIP_NS}"><sheets>${sheets
        .map(
          (sheet, index) =>
            `<sheet name="${xmlText(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
        )
        .join("")}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: `${XML_DECLARATION}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
        .map(
          (sheet, index) =>
            `<Relationship Id="rId${index + 1}" Type="${RELATIONSHIP_NS}/worksheet" Target="${sheet.path}"/>`,
        )
        .join(
          "",
        )}<Relationship Id="rId${sheets.length + 1}" Type="${RELATIONSHIP_NS}/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: "xl/styles.xml", data: styles },
  ];
  if (note)
    parts.push({
      name: "xl/worksheets/sheet2.xml",
      data: `${XML_DECLARATION}<worksheet xmlns="${SPREADSHEET_NS}"><cols><col min="1" max="1" width="100" customWidth="1"/></cols><sheetData><row r="1">${textCell("A1", note)}</row></sheetData></worksheet>`,
    });
  return parts;
}

// ---------------------------------------------------------------------------
// ZIP headers. The CRC is the caller's: Node's zlib on the server, a table in the browser.

/** 1980-01-01 00:00, the earliest DOS date: a fixed time keeps files the same for the same data. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;
/** UTF-8 names. */
export const ZIP_FLAG_UTF8 = 0x0800;
/** CRC and sizes follow the data, in a data descriptor. */
export const ZIP_FLAG_DESCRIPTOR = 0x0008;
export const ZIP_STORED = 0;
export const ZIP_DEFLATED = 8;

export type ZipEntry = {
  readonly name: Uint8Array;
  readonly flags: number;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly offset: number;
};

/** A ZIP's 32-bit fields; past them the file would need ZIP64. */
export function zipU32(value: number) {
  if (value > 0xffffffff) throw new Error("The file is too large for a ZIP without ZIP64.");
  return value;
}

export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

export function zipLocalHeader(entry: Omit<ZipEntry, "offset">) {
  const header = new DataView(new ArrayBuffer(30));
  header.setUint32(0, 0x04034b50, true);
  header.setUint16(4, 20, true);
  header.setUint16(6, entry.flags, true);
  header.setUint16(8, entry.method, true);
  header.setUint16(10, DOS_TIME, true);
  header.setUint16(12, DOS_DATE, true);
  header.setUint32(14, entry.crc, true);
  header.setUint32(18, zipU32(entry.compressedSize), true);
  header.setUint32(22, zipU32(entry.size), true);
  header.setUint16(26, entry.name.length, true);
  return concatBytes([new Uint8Array(header.buffer), entry.name]);
}

export function zipCentralHeader(entry: ZipEntry) {
  const header = new DataView(new ArrayBuffer(46));
  header.setUint32(0, 0x02014b50, true);
  header.setUint16(4, 20, true);
  header.setUint16(6, 20, true);
  header.setUint16(8, entry.flags, true);
  header.setUint16(10, entry.method, true);
  header.setUint16(12, DOS_TIME, true);
  header.setUint16(14, DOS_DATE, true);
  header.setUint32(16, entry.crc, true);
  header.setUint32(20, zipU32(entry.compressedSize), true);
  header.setUint32(24, zipU32(entry.size), true);
  header.setUint16(28, entry.name.length, true);
  header.setUint32(42, zipU32(entry.offset), true);
  return concatBytes([new Uint8Array(header.buffer), entry.name]);
}

/** The central directory and its end record, for entries written before `directoryOffset`. */
export function zipEnd(entries: readonly ZipEntry[], directoryOffset: number) {
  const directory = concatBytes(entries.map(zipCentralHeader));
  const record = new DataView(new ArrayBuffer(22));
  record.setUint32(0, 0x06054b50, true);
  record.setUint16(8, entries.length, true);
  record.setUint16(10, entries.length, true);
  record.setUint32(12, zipU32(directory.length), true);
  record.setUint32(16, zipU32(directoryOffset), true);
  return concatBytes([directory, new Uint8Array(record.buffer)]);
}
