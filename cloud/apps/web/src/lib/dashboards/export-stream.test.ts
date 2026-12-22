import { crc32, inflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  csvField,
  EXPORT_PAGE_ROWS,
  exportFilename,
  exportStream,
  MAX_EXPORT_ROWS,
  type ExportColumn,
  type ExportFetch,
  type ExportRow,
} from "./export-stream";

/** A result of `total` rows served a page at a time, recording each query. */
function source(total: number, row: (index: number) => ExportRow = (index) => ({ n: index })) {
  const calls: { offset: number; limit: number }[] = [];
  const fetchPage: ExportFetch = async (offset, limit) => {
    calls.push({ offset, limit });
    const end = Math.min(total, offset + limit);
    return {
      rows: Array.from({ length: Math.max(0, end - offset) }, (_, index) => row(offset + index)),
    };
  };
  return { calls, fetchPage };
}

async function bytesOf(stream: ReadableStream<Uint8Array>) {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const textOf = async (stream: ReadableStream<Uint8Array>) =>
  new TextDecoder().decode(await bytesOf(stream));

/**
 * The files in a ZIP, read through its central directory as Excel does,
 * checking each local header, data descriptor and CRC along the way.
 */
function unzip(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  const directorySize = view.getUint32(end + 12, true);
  let at = view.getUint32(end + 16, true);
  expect(at + directorySize).toBe(end);
  const files = new Map<string, string>();
  for (let index = 0; index < count; index += 1) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const offset = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;

    expect(view.getUint32(offset, true)).toBe(0x04034b50);
    expect(view.getUint16(offset + 8, true)).toBe(method);
    const dataStart =
      offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
    const data = bytes.subarray(dataStart, dataStart + compressedSize);
    const content = method === 8 ? inflateRawSync(data) : Buffer.from(data);
    expect(content.length, name).toBe(size);
    expect(crc32(content), name).toBe(crc);
    if (flags & 0x0008) {
      const descriptor = dataStart + compressedSize;
      expect(view.getUint32(descriptor, true)).toBe(0x08074b50);
      expect(view.getUint32(descriptor + 4, true)).toBe(crc);
      expect(view.getUint32(descriptor + 8, true)).toBe(compressedSize);
      expect(view.getUint32(descriptor + 12, true)).toBe(size);
    }
    files.set(name, content.toString("utf8"));
  }
  return files;
}

/** Every opened element closes in order: a cheap check the XML is well formed. */
function expectWellFormed(xml: string) {
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, "");
  const open: string[] = [];
  for (const match of body.matchAll(/<(\/?)([A-Za-z][\w:]*)[^>]*?(\/?)>/g)) {
    const [, closing, name, selfClosing] = match;
    if (selfClosing) continue;
    if (closing) expect(open.pop()).toBe(name);
    else open.push(name!);
  }
  expect(open).toEqual([]);
  // Text holds no raw markup characters.
  expect(body.replace(/<[^>]*>/g, "")).not.toMatch(/[<>]|&(?!(amp|lt|gt|quot);)/);
}

/** Each sheet row's cells as [reference, type, style, value]. */
function sheetRows(xml: string) {
  return [...xml.matchAll(/<row r="(\d+)">(.*?)<\/row>/g)].map(([, number, cells]) => ({
    number: Number(number),
    cells: [
      ...cells!.matchAll(
        /<c r="([A-Z]+\d+)"(?: t="(\w+)")?(?: s="(\d+)")?>(?:<v>(.*?)<\/v>|<is><t[^>]*>(.*?)<\/t><\/is>)<\/c>/g,
      ),
    ].map(([, ref, type, style, value, text]) => [ref, type ?? "n", style ?? null, value ?? text]),
  }));
}

describe("csvField", () => {
  it("quotes commas, quotes and line breaks as RFC 4180 says", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField("a,b")).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField("two\nlines")).toBe('"two\nlines"');
    expect(csvField("cr\rlf")).toBe('"cr\rlf"');
  });

  it("writes nothing for null, numbers as they are and objects as JSON", () => {
    expect(csvField(null)).toBe("");
    expect(csvField(undefined)).toBe("");
    expect(csvField(1234.5)).toBe("1234.5");
    expect(csvField(10n ** 20n)).toBe("100000000000000000000");
    expect(csvField(true)).toBe("true");
    expect(csvField({ a: 1, b: [2, 3] })).toBe('"{""a"":1,""b"":[2,3]}"');
    expect(csvField(new Date(Date.UTC(2026, 0, 2)))).toBe("2026-01-02T00:00:00.000Z");
  });

  it("guards text that a spreadsheet would run as a formula", () => {
    expect(csvField("=SUM(A1:A9)")).toBe("'=SUM(A1:A9)");
    expect(csvField("+cmd")).toBe("'+cmd");
    expect(csvField("-2+3")).toBe("'-2+3");
    expect(csvField("@user")).toBe("'@user");
    expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvField("\tindent")).toBe("'\tindent");
  });

  it("leaves negative numbers alone, as numbers or as text that is only a number", () => {
    expect(csvField(-42)).toBe("-42");
    expect(csvField(-0.5)).toBe("-0.5");
    expect(csvField("-42")).toBe("-42");
    expect(csvField("-1.5e3")).toBe("-1.5e3");
  });
});

describe("exportFilename", () => {
  it("makes a safe file name from a title", () => {
    expect(exportFilename("Revenue by region", "csv")).toBe("revenue-by-region.csv");
    expect(exportFilename('Café / Q3: "top" 10', "xlsx")).toBe("cafe-q3-top-10.xlsx");
    expect(exportFilename("   ", "csv")).toBe("export.csv");
    expect(exportFilename("数据", "xlsx")).toBe("export.xlsx");
    expect(exportFilename("a".repeat(100), "csv")).toBe(`${"a".repeat(60)}.csv`);
  });
});

describe("exportStream as CSV", () => {
  const columns: ExportColumn[] = [
    { field: "name", label: "Customer, name" },
    { field: "amount", label: "Amount" },
    { field: "note", label: "=Note" },
  ];

  it("writes a BOM, the labels as a header, then every row", async () => {
    const rows = [
      { name: "Acme", amount: -12.5, note: "=1+1" },
      { name: 'Big "B"', amount: null, note: { tags: ["x"] } },
      { name: "Line\nbreak", amount: 3, note: undefined },
    ];
    const result = exportStream({
      format: "csv",
      columns,
      fetchPage: async (offset, limit) => ({ rows: rows.slice(offset, offset + limit) }),
    });
    expect(result.contentType).toBe("text/csv; charset=utf-8");
    expect(result.extension).toBe("csv");
    const bytes = await bytesOf(result.stream);
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes.subarray(3))).toBe(
      [
        '"Customer, name",Amount,\'=Note',
        "Acme,-12.5,'=1+1",
        '"Big ""B""",,"{""tags"":[""x""]}"',
        '"Line\nbreak",3,',
        "",
      ].join("\r\n"),
    );
    await expect(result.done).resolves.toEqual({ rows: 3, truncated: false });
  });

  it("pages the gateway by limit and offset and stops at a short page", async () => {
    const { calls, fetchPage } = source(25);
    const result = exportStream({
      format: "csv",
      columns: [{ field: "n", label: "n" }],
      fetchPage,
      pageRows: 10,
    });
    const text = await textOf(result.stream);
    expect(calls).toEqual([
      { offset: 0, limit: 10 },
      { offset: 10, limit: 10 },
      { offset: 20, limit: 10 },
    ]);
    expect(text.split("\r\n").filter(Boolean)).toHaveLength(26);
    await expect(result.done).resolves.toEqual({ rows: 25, truncated: false });
  });

  it("asks for an empty last page when the result ends on a page boundary", async () => {
    const { calls, fetchPage } = source(20);
    const result = exportStream({
      format: "csv",
      columns: [{ field: "n", label: "n" }],
      fetchPage,
      pageRows: 10,
    });
    await textOf(result.stream);
    expect(calls.map((call) => call.offset)).toEqual([0, 10, 20]);
    await expect(result.done).resolves.toEqual({ rows: 20, truncated: false });
  });

  it("stops at maxRows and says the result had more", async () => {
    const { calls, fetchPage } = source(1_000);
    const result = exportStream({
      format: "csv",
      columns: [{ field: "n", label: "n" }],
      fetchPage,
      pageRows: 10,
      maxRows: 25,
    });
    const lines = (await textOf(result.stream)).split("\r\n").filter(Boolean);
    expect(lines).toHaveLength(26);
    expect(lines.at(-1)).toBe("24");
    // The last page asks for one row past the cap, to tell "exactly 25" from "more".
    expect(calls).toEqual([
      { offset: 0, limit: 10 },
      { offset: 10, limit: 10 },
      { offset: 20, limit: 6 },
    ]);
    await expect(result.done).resolves.toEqual({ rows: 25, truncated: true });
  });

  it("tells a result of exactly maxRows from a longer one", async () => {
    const exact = source(30);
    const whole = exportStream({
      format: "csv",
      columns: [{ field: "n", label: "n" }],
      fetchPage: exact.fetchPage,
      pageRows: 10,
      maxRows: 30,
    });
    await textOf(whole.stream);
    // Pages fill the cap exactly, so a one-row query checks for more.
    expect(exact.calls.at(-1)).toEqual({ offset: 30, limit: 1 });
    await expect(whole.done).resolves.toEqual({ rows: 30, truncated: false });

    const longer = source(31);
    const cut = exportStream({
      format: "csv",
      columns: [{ field: "n", label: "n" }],
      fetchPage: longer.fetchPage,
      pageRows: 10,
      maxRows: 30,
    });
    await textOf(cut.stream);
    await expect(cut.done).resolves.toEqual({ rows: 30, truncated: true });
  });

  it("defaults to the gateway's page size and the 1M cap", async () => {
    expect(EXPORT_PAGE_ROWS).toBe(10_000);
    expect(MAX_EXPORT_ROWS).toBe(1_000_000);
    const { calls, fetchPage } = source(25_000);
    const result = exportStream({
      format: "csv",
      columns: [{ field: "n", label: "n" }],
      fetchPage,
      pageRows: 50_000,
    });
    await textOf(result.stream);
    expect(calls.map((call) => [call.offset, call.limit])).toEqual([
      [0, 10_000],
      [10_000, 10_000],
      [20_000, 10_000],
    ]);
  });

  it("fetches a page only when the reader asks for more", async () => {
    const { calls, fetchPage } = source(100);
    const result = exportStream({
      format: "csv",
      columns: [{ field: "n", label: "n" }],
      fetchPage,
      pageRows: 10,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toHaveLength(0);

    const reader = result.stream.getReader();
    const first = await reader.read();
    // The first chunk carries the header and the first page.
    expect(new TextDecoder().decode(first.value).split("\r\n").filter(Boolean)).toHaveLength(11);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toHaveLength(1);

    await reader.read();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toHaveLength(2);

    await reader.cancel();
    await expect(result.done).rejects.toBeDefined();
    expect(calls).toHaveLength(2);
  });

  it("fails the stream and the summary when a page fails", async () => {
    const fetchPage = vi
      .fn<ExportFetch>()
      .mockResolvedValueOnce({ rows: Array.from({ length: 10 }, (_, n) => ({ n })) })
      .mockRejectedValueOnce(new Error("gateway refused"));
    const result = exportStream({
      format: "csv",
      columns: [{ field: "n", label: "n" }],
      fetchPage,
      pageRows: 10,
    });
    await expect(textOf(result.stream)).rejects.toThrow("gateway refused");
    await expect(result.done).rejects.toThrow("gateway refused");
  });

  it("stops when the signal aborts", async () => {
    const controller = new AbortController();
    const { calls, fetchPage } = source(100);
    const result = exportStream({
      format: "csv",
      columns: [{ field: "n", label: "n" }],
      fetchPage,
      pageRows: 10,
      signal: controller.signal,
    });
    const reader = result.stream.getReader();
    await reader.read();
    controller.abort();
    await expect(reader.read()).rejects.toBeDefined();
    expect(calls).toHaveLength(1);
    await expect(result.done).rejects.toBeDefined();
  });
});

describe("exportStream as XLSX", () => {
  it("writes a workbook whose sheet holds the header and every row", async () => {
    const rows = [
      { region: "EMEA", revenue: 1200.5, share: 0.25, orders: "42", zip: "02134", ok: true },
      {
        region: "<A & B>",
        revenue: -3,
        share: null,
        orders: "18446744073709551615",
        zip: "x",
        ok: false,
      },
      {
        region: "bell\u0007 tab\tend ",
        revenue: 10n,
        share: "0.5",
        orders: { a: 1 },
        zip: "",
        ok: null,
      },
    ];
    const columns: ExportColumn[] = [
      { field: "region", label: "Region" },
      {
        field: "revenue",
        label: "Revenue",
        format: { kind: "currency", currency: "EUR", decimals: 2 },
      },
      { field: "share", label: "Share", format: { kind: "percent" } },
      { field: "orders", label: "Orders" },
      { field: "zip", label: "Zip" },
      { field: "ok", label: "OK?" },
    ];
    const result = exportStream({
      format: "xlsx",
      columns,
      sheetName: "Revenue: by [region]",
      fetchPage: async (offset, limit) => ({ rows: rows.slice(offset, offset + limit) }),
    });
    expect(result.contentType).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    const files = unzip(await bytesOf(result.stream));
    expect([...files.keys()].sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
    ]);
    for (const xml of files.values()) expectWellFormed(xml);

    expect(files.get("xl/workbook.xml")).toContain('<sheet name="Revenue  by  region" sheetId="1"');
    const styles = files.get("xl/styles.xml")!;
    expect(styles).toContain('formatCode="&quot;€&quot;#,##0.00"');
    expect(styles).toContain('formatCode="0.0%"');
    expect(styles).toContain("<b/>");

    const sheet = files.get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain('<pane ySplit="1"');
    expect(sheetRows(sheet)).toEqual([
      {
        number: 1,
        cells: [
          ["A1", "inlineStr", "1", "Region"],
          ["B1", "inlineStr", "1", "Revenue"],
          ["C1", "inlineStr", "1", "Share"],
          ["D1", "inlineStr", "1", "Orders"],
          ["E1", "inlineStr", "1", "Zip"],
          ["F1", "inlineStr", "1", "OK?"],
        ],
      },
      {
        number: 2,
        cells: [
          ["A2", "inlineStr", null, "EMEA"],
          ["B2", "n", "2", "1200.5"],
          ["C2", "n", "3", "0.25"],
          ["D2", "n", null, "42"],
          // Leading zeros stay text.
          ["E2", "inlineStr", null, "02134"],
          ["F2", "b", null, "1"],
        ],
      },
      {
        number: 3,
        cells: [
          ["A3", "inlineStr", null, "&lt;A &amp; B&gt;"],
          ["B3", "n", "2", "-3"],
          // Too many digits for Excel to hold exactly: kept as text.
          ["D3", "inlineStr", null, "18446744073709551615"],
          ["E3", "inlineStr", null, "x"],
          ["F3", "b", null, "0"],
        ],
      },
      {
        number: 4,
        cells: [
          // The bell character isn't allowed in XML; a tab is.
          ["A4", "inlineStr", null, "bell tab\tend "],
          ["B4", "n", "2", "10"],
          ["C4", "n", "3", "0.5"],
          ["D4", "inlineStr", null, "{&quot;a&quot;:1}"],
        ],
      },
    ]);
    expect(sheet).toContain('<t xml:space="preserve">bell tab\tend </t>');
    await expect(result.done).resolves.toEqual({ rows: 3, truncated: false });
  });

  it("adds an About sheet when rows were left out", async () => {
    const { fetchPage } = source(50);
    const result = exportStream({
      format: "xlsx",
      columns: [{ field: "n", label: "n" }],
      fetchPage,
      pageRows: 10,
      maxRows: 15,
    });
    const files = unzip(await bytesOf(result.stream));
    await expect(result.done).resolves.toEqual({ rows: 15, truncated: true });
    const rows = sheetRows(files.get("xl/worksheets/sheet1.xml")!);
    expect(rows).toHaveLength(16);
    expect(rows.at(-1)).toEqual({ number: 16, cells: [["A16", "n", null, "14"]] });
    expect(files.get("xl/workbook.xml")).toContain('<sheet name="About" sheetId="2" r:id="rId2"/>');
    expect(files.get("xl/_rels/workbook.xml.rels")).toContain('Target="worksheets/sheet2.xml"');
    expect(files.get("[Content_Types].xml")).toContain('PartName="/xl/worksheets/sheet2.xml"');
    expect(files.get("xl/worksheets/sheet2.xml")).toContain("first 15 rows");
    for (const xml of files.values()) expectWellFormed(xml);
  });

  it("stops before the sheet outgrows a plain ZIP and says so", async () => {
    const { fetchPage } = source(1_000, (n) => ({ n, text: "x".repeat(100) }));
    const result = exportStream({
      format: "xlsx",
      columns: [
        { field: "n", label: "n" },
        { field: "text", label: "text" },
      ],
      fetchPage,
      pageRows: 100,
      maxSheetBytes: 20_000,
    });
    const files = unzip(await bytesOf(result.stream));
    const sheet = files.get("xl/worksheets/sheet1.xml")!;
    expect(Buffer.byteLength(sheet)).toBeLessThanOrEqual(20_000);
    const summary = await result.done;
    expect(summary.truncated).toBe(true);
    expect(summary.rows).toBeGreaterThan(50);
    expect(sheetRows(sheet)).toHaveLength(summary.rows + 1);
    expect(files.has("xl/worksheets/sheet2.xml")).toBe(true);
  });

  it("writes an empty result as a header-only sheet", async () => {
    const result = exportStream({
      format: "xlsx",
      columns: [{ field: "n", label: "n" }],
      fetchPage: async () => ({ rows: [] }),
    });
    const files = unzip(await bytesOf(result.stream));
    expect(sheetRows(files.get("xl/worksheets/sheet1.xml")!)).toHaveLength(1);
    await expect(result.done).resolves.toEqual({ rows: 0, truncated: false });
  });

  it("fetches nothing until read", async () => {
    const { calls, fetchPage } = source(100);
    const result = exportStream({
      format: "xlsx",
      columns: [{ field: "n", label: "n" }],
      fetchPage,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toHaveLength(0);
    await result.stream.cancel();
    await expect(result.done).rejects.toBeDefined();
  });
});

describe("exportStream at size", () => {
  const ROWS = 200_000;
  const columns: ExportColumn[] = [
    { field: "id", label: "ID" },
    { field: "day", label: "Day" },
    { field: "region", label: "Region" },
    { field: "customer", label: "Customer" },
    { field: "revenue", label: "Revenue", format: { kind: "currency", currency: "USD" } },
    { field: "orders", label: "Orders" },
  ];
  const row = (index: number): ExportRow => ({
    id: index,
    day: `2026-${String((index % 12) + 1).padStart(2, "0")}-${String((index % 28) + 1).padStart(2, "0")}`,
    region: ["AMER", "EMEA", "APAC"][index % 3],
    customer: `Customer ${index % 5_000}, Ltd`,
    revenue: Math.round(index * 1.37 * 100) / 100,
    orders: String(index % 97),
  });

  it("streams 200k rows of CSV in pages without holding the file", async () => {
    const { calls, fetchPage } = source(ROWS, row);
    const result = exportStream({ format: "csv", columns, fetchPage });
    const reader = result.stream.getReader();
    let lines = 0;
    let largest = 0;
    let last = "";
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      largest = Math.max(largest, chunk.value.length);
      const text = new TextDecoder().decode(chunk.value);
      lines += text.split("\r\n").length - 1;
      last = text;
    }
    expect(lines).toBe(ROWS + 1);
    expect(last.trimEnd().split("\r\n").at(-1)).toMatch(/^199999,/);
    expect(calls).toHaveLength(ROWS / EXPORT_PAGE_ROWS + 1);
    // One page at a time.
    expect(largest).toBeLessThan(2_000_000);
    await expect(result.done).resolves.toEqual({ rows: ROWS, truncated: false });
  }, 30_000);

  it("streams 200k rows of XLSX that unzip to every row", async () => {
    const { fetchPage } = source(ROWS, row);
    const result = exportStream({ format: "xlsx", columns, fetchPage, sheetName: "Orders" });
    const chunks: Uint8Array[] = [];
    let largest = 0;
    const reader = result.stream.getReader();
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      chunks.push(chunk.value);
      largest = Math.max(largest, chunk.value.length);
    }
    const bytes = Buffer.concat(chunks);
    const files = unzip(bytes);
    const sheet = files.get("xl/worksheets/sheet1.xml")!;
    // Deflated far below the sheet's own size.
    expect(bytes.length).toBeLessThan(Buffer.byteLength(sheet) / 4);
    expect(largest).toBeLessThan(2_000_000);
    expect(sheet.match(/<row /g)).toHaveLength(ROWS + 1);
    expect(sheet).toContain(`<row r="${ROWS + 1}"><c r="A${ROWS + 1}"><v>${ROWS - 1}</v></c>`);
    await expect(result.done).resolves.toEqual({ rows: ROWS, truncated: false });
  }, 60_000);
});
