import {
  concatBytes,
  csvField,
  exportFilename,
  SHEET_TAIL,
  sheetHead,
  sheetLayout,
  sheetRow,
  sheetTabName,
  workbookParts,
  ZIP_FLAG_UTF8,
  ZIP_STORED,
  zipEnd,
  zipLocalHeader,
  type ZipEntry,
} from "../../charts/workbook";
import type { Row } from "../../protocol";

/**
 * Downloads of what a chart or table shows: CSV and XLSX of its rows,
 * PNG of its picture. Pure builders are exported for tests; `download*`
 * hand the file to the browser. Nothing leaves the page.
 *
 * Cells are written by the chart core's workbook encoder
 * (`charts/workbook.ts`), the one the app's server downloads use, so a value
 * reads the same in either file. Only the ZIP differs: stored here, with a
 * table CRC, where the server deflates as it streams.
 */

const columnsOf = (rows: readonly Row[]) => {
  const seen = new Set<string>();
  for (const row of rows) for (const key of Object.keys(row)) seen.add(key);
  return [...seen];
};

/**
 * RFC 4180 CSV, with the fields' labels as headers. Text that starts like a
 * formula gets a leading apostrophe; numbers, and text that is only a number
 * ("-12.5"), are left alone.
 */
export function rowsToCsv(rows: readonly Row[], labels: Readonly<Record<string, string>> = {}) {
  const columns = columnsOf(rows);
  const line = (cells: readonly unknown[]) => cells.map(csvField).join(",");
  return [
    line(columns.map((column) => labels[column] ?? column)),
    ...rows.map((row) => line(columns.map((column) => row[column]))),
  ].join("\r\n");
}

// --- XLSX: the shared workbook, zipped without compression. ---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A zip of stored (uncompressed) files: enough for an XLSX, which any spreadsheet opens. */
export function zipStored(files: readonly { readonly name: string; readonly data: string }[]) {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const entries: ZipEntry[] = [];
  let offset = 0;
  for (const file of files) {
    const data = encoder.encode(file.data);
    const entry: ZipEntry = {
      name: encoder.encode(file.name),
      flags: ZIP_FLAG_UTF8,
      method: ZIP_STORED,
      crc: crc32(data),
      compressedSize: data.length,
      size: data.length,
      offset,
    };
    const local = zipLocalHeader(entry);
    entries.push(entry);
    chunks.push(local, data);
    offset += local.length + data.length;
  }
  return concatBytes([...chunks, zipEnd(entries, offset)]);
}

/**
 * One sheet of rows as an XLSX workbook: numbers Excel holds exactly as
 * numbers ("00123" and long ids stay text), booleans as booleans, everything
 * else as text, each cell at most Excel's 32,767 characters.
 */
export function rowsToXlsx(
  rows: readonly Row[],
  labels: Readonly<Record<string, string>> = {},
  sheet = "Data",
) {
  const layout = sheetLayout(
    columnsOf(rows).map((field) => ({ field, label: labels[field] ?? field })),
  );
  const sheetXml =
    sheetHead(layout) +
    rows.map((row, index) => sheetRow(layout, row, index + 2)).join("") +
    SHEET_TAIL;
  return zipStored([
    { name: "xl/worksheets/sheet1.xml", data: sheetXml },
    ...workbookParts(sheetTabName(sheet), layout.stylesXml, null),
  ]);
}

/** A safe file name from a title: "Revenue by region" → "revenue-by-region". The shared `exportFilename`. */
export const fileNameOf = (title: string, extension: string) => exportFilename(title, extension);

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function downloadCsv(rows: readonly Row[], title: string, labels?: Record<string, string>) {
  // A byte-order mark so Excel reads UTF-8.
  save(
    new Blob(["\uFEFF", rowsToCsv(rows, labels)], { type: "text/csv;charset=utf-8" }),
    fileNameOf(title, "csv"),
  );
}

export function downloadXlsx(rows: readonly Row[], title: string, labels?: Record<string, string>) {
  const bytes = rowsToXlsx(rows, labels, title);
  save(
    new Blob([bytes.buffer as ArrayBuffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    }),
    fileNameOf(title, "xlsx"),
  );
}

const STYLE_PROPS = [
  "fill",
  "stroke",
  "stroke-width",
  "stroke-dasharray",
  "stroke-opacity",
  "fill-opacity",
  "opacity",
  "font-size",
  "font-family",
  "font-weight",
  "color",
  "background-color",
  "border-top",
  "border-bottom",
  "border-left",
  "border-right",
  "border-radius",
  "padding",
  "text-align",
  "display",
  "flex-direction",
  "align-items",
  "justify-content",
  "gap",
  "width",
  "height",
  "white-space",
  "writing-mode",
  "transform",
  "line-height",
  "letter-spacing",
  "background",
];

/** A copy of `node` with every element's computed look written inline, so it draws the same outside the page. */
function inlined(node: HTMLElement) {
  const copy = node.cloneNode(true) as HTMLElement;
  const from = [node, ...node.querySelectorAll("*")];
  const to = [copy, ...copy.querySelectorAll("*")];
  from.forEach((element, index) => {
    const target = to[index] as HTMLElement | SVGElement | undefined;
    if (!target) return;
    const style = getComputedStyle(element);
    target.setAttribute(
      "style",
      `${STYLE_PROPS.map((prop) => `${prop}:${style.getPropertyValue(prop)}`).join(";")};box-sizing:border-box`,
    );
  });
  return copy;
}

/** A PNG of an element as drawn, at twice its size, on the card's background. */
export async function elementToPng(node: HTMLElement, background: string) {
  const { width, height } = node.getBoundingClientRect();
  const copy = inlined(node);
  copy.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${new XMLSerializer().serializeToString(copy)}</foreignObject></svg>`;
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const context = canvas.getContext("2d")!;
  context.fillStyle = background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.scale(scale, scale);
  context.drawImage(image, 0, 0);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("The image could not be made."))),
      "image/png",
    ),
  );
}

export async function downloadPng(node: HTMLElement, title: string) {
  const background = getComputedStyle(node).backgroundColor;
  const fill =
    !background || background === "rgba(0, 0, 0, 0)" || background === "transparent"
      ? getComputedStyle(document.body).backgroundColor || "#ffffff"
      : background;
  save(await elementToPng(node, fill), fileNameOf(title, "png"));
}
