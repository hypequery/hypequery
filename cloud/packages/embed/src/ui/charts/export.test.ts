import { describe, expect, it } from "vitest";
import { EXCEL_MAX_CELL_TEXT } from "../../charts";
import { fileNameOf, rowsToCsv, rowsToXlsx } from "./export";

/** The stored sheet's XML: the SDK's ZIP doesn't compress, so it reads as text. */
const sheetOf = (bytes: Uint8Array) => {
  const text = new TextDecoder().decode(bytes);
  return text.slice(text.indexOf("<worksheet"), text.indexOf("</worksheet>"));
};

describe("the SDK's CSV", () => {
  it("leaves text that is only a number alone", () => {
    expect(rowsToCsv([{ delta: "-12.5" }, { delta: "+3" }, { delta: "-1e6" }])).toBe(
      "delta\r\n-12.5\r\n+3\r\n-1e6",
    );
  });

  it("still guards text that starts like a formula", () => {
    expect(rowsToCsv([{ v: "-A1" }, { v: "@x" }, { v: "=1+1" }])).toBe("v\r\n'-A1\r\n'@x\r\n'=1+1");
  });

  it("writes negative numbers, dates and big integers as values", () => {
    expect(rowsToCsv([{ n: -2, at: new Date(Date.UTC(2026, 0, 2)), big: 10n ** 20n }])).toBe(
      "n,at,big\r\n-2,2026-01-02T00:00:00.000Z,100000000000000000000",
    );
  });
});

describe("the SDK's XLSX", () => {
  it("keeps zero-padded codes as text", () => {
    const sheet = sheetOf(rowsToXlsx([{ zip: "00123" }]));
    expect(sheet).toContain('<c r="A2" t="inlineStr"><is><t>00123</t></is></c>');
    expect(sheet).not.toContain("<v>123</v>");
  });

  it("keeps ids longer than 15 digits as text", () => {
    const sheet = sheetOf(rowsToXlsx([{ id: "12345678901234567", n: "123456789012345" }]));
    expect(sheet).toContain("<t>12345678901234567</t>");
    expect(sheet).toContain('<c r="B2"><v>123456789012345</v></c>');
  });

  it("caps a cell at the most Excel holds", () => {
    const sheet = sheetOf(rowsToXlsx([{ note: "x".repeat(EXCEL_MAX_CELL_TEXT + 500) }]));
    const body = /<c r="A2"[^>]*><is><t>(x+)<\/t>/.exec(sheet)?.[1];
    expect(body?.length).toBe(EXCEL_MAX_CELL_TEXT);
  });

  it("writes numbers, numeric text and booleans as values", () => {
    const sheet = sheetOf(rowsToXlsx([{ a: 10, b: "-12.5", c: true }], { a: "Revenue" }));
    expect(sheet).toContain('<c r="A1" t="inlineStr" s="1"><is><t>Revenue</t></is></c>');
    expect(sheet).toContain('<c r="A2"><v>10</v></c>');
    expect(sheet).toContain('<c r="B2"><v>-12.5</v></c>');
    expect(sheet).toContain('<c r="C2" t="b"><v>1</v></c>');
  });

  it("names the tab as Excel allows", () => {
    const text = new TextDecoder().decode(rowsToXlsx([{ a: 1 }], {}, "Revenue: by/region"));
    expect(text).toContain('<sheet name="Revenue  by region" sheetId="1" r:id="rId1"/>');
  });
});

describe("download names", () => {
  it("fold accents rather than drop the letter", () => {
    expect(fileNameOf("Café revenue", "csv")).toBe("cafe-revenue.csv");
    expect(fileNameOf("Ünïcödé", "xlsx")).toBe("unicode.xlsx");
    expect(fileNameOf("", "png")).toBe("export.png");
  });

  it("don't end in a dash after cutting a long title", () => {
    expect(fileNameOf(`${"a".repeat(59)} b`, "csv")).toBe(`${"a".repeat(59)}.csv`);
  });
});
