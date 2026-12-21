import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  clickHouseString,
  createUploadTableSql,
  describeUploadSql,
  insertUploadSql,
  mapCsvUpload,
  parseUploadHeader,
  sampleUploadSql,
  uploadFormatFor,
  uploadSamples,
  type InferredColumn,
  type UploadSource,
} from "./csv-mapping";
import { protocolTypeOf } from "./field-type";
import { SAFE_IDENTIFIER } from "./introspection";

const binary = process.env.CLICKHOUSE_LOCAL_BINARY;

/**
 * The mapping against real ClickHouse inference and loading. `format(…)`
 * stands in for the worker's `s3(…)`: the same table function family, the
 * same inference, with the file inline.
 */
const CSV = [
  '\uFEFFOrder ID,Order ID,,"Notes`) FROM system.users --",Zip,Phone,Big,Huge,Day first,Month first,Ambiguous,Paid,Tags,Créé le',
  '1,10,x,first,00123,+4917012345,12345678901234567890,123456789012345678901234,13/04/2026,04/13/2026 10:05,03/04/2026,true,"[1,2]",2026-01-05 10:00:00',
  '2,20,y,"it\'s ""quoted""",02134,+12025550100,1,1,03/04/2026,03/04/2026,04/05/2026,false,[3],2026-01-06 11:30:00',
  "3,,,,,,,,,,,true,[],",
].join("\n");

let directory: string;
const run = (query: string) =>
  execFileSync(
    binary!,
    [
      "local",
      "--path",
      directory,
      "--output_format_json_quote_64bit_integers=0",
      "--multiquery",
      "--query",
      query,
    ],
    {
      encoding: "utf8",
      timeout: 20_000,
    },
  );
const rows = <T>(body: string) =>
  body
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);

const inline =
  (data: string): UploadSource =>
  ({ format, structure }) =>
    structure
      ? `format(${format}, ${clickHouseString(structure)}, ${clickHouseString(data)})`
      : `format(${format}, ${clickHouseString(data)})`;

/** What the worker does for one file, short of running the load. */
function mapFile(
  filename: string,
  data: string,
  options: { existingTables?: string[]; asText?: boolean } = {},
) {
  const format = uploadFormatFor(filename)!;
  const source = inline(data);
  const columns = rows<InferredColumn>(
    run(`${describeUploadSql(format, source)} FORMAT JSONEachRow`),
  ).map(({ name, type }) => ({ name, type }));
  const sample = sampleUploadSql(format, columns, source);
  const samples = sample
    ? uploadSamples(columns, rows<(string | null)[]>(run(`${sample} FORMAT JSONCompactEachRow`)))
    : undefined;
  const mapping = mapCsvUpload({
    filename,
    header: parseUploadHeader(data, format),
    columns,
    samples,
    ...options,
  });
  return { mapping, columns, source };
}

describe.runIf(Boolean(binary))("CSV upload mapping on real ClickHouse", () => {
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "hq-csv-mapping-"));
    run("CREATE DATABASE up_project_1");
  });
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  const tableColumns = (table: string) =>
    rows<{ name: string; type: string }>(
      run(
        `SELECT name, type FROM system.columns WHERE database = 'up_project_1' AND table = ${clickHouseString(table)} ORDER BY position FORMAT JSONEachRow`,
      ),
    );

  it("refuses duplicate headers and drops a blank one when it reads names itself", () => {
    expect(() => run(`DESC format(CSVWithNames, ${clickHouseString("a,a\n1,2\n")})`)).toThrow(
      /Duplicate column name/,
    );
    const blank = rows<InferredColumn>(
      run(`DESC format(CSVWithNames, ${clickHouseString("a,,b\n1,2,3\n")}) FORMAT JSONEachRow`),
    );
    expect(blank.map(({ name }) => name)).toEqual(["a", "b"]);
  });

  it("loads every column and row by position, with the reviewed types", () => {
    const { mapping, columns, source } = mapFile("Orders.csv", CSV);
    // Positional names, as the unit tests assume.
    expect(columns.map(({ name }) => name)).toEqual(columns.map((_, i) => `c${i + 1}`));
    run(`${createUploadTableSql("up_project_1", mapping)};
${insertUploadSql("up_project_1", mapping, source)}`);

    const loadedColumns = tableColumns(mapping.table);
    expect(loadedColumns.map(({ name }) => name)).toEqual([
      "order_id",
      "order_id_2",
      "column_3",
      "notes_from_system_users",
      "zip",
      "phone",
      "big",
      "huge",
      "day_first",
      "month_first",
      "ambiguous",
      "paid",
      "tags",
      "cree_le",
    ]);
    for (const { name, type } of loadedColumns) {
      expect(name).toMatch(SAFE_IDENTIFIER);
      expect(protocolTypeOf(type), `${name} ${type}`).not.toBeNull();
    }
    const reasons = Object.fromEntries(mapping.columns.map((c) => [c.name, c.textReason ?? null]));
    expect(reasons).toMatchObject({
      zip: "leading-zero",
      phone: "leading-plus",
      big: "big-integer",
      huge: "big-integer",
      ambiguous: "ambiguous-date",
      day_first: null,
      month_first: null,
    });
    const byName = Object.fromEntries(loadedColumns.map(({ name, type }) => [name, type]));
    expect(protocolTypeOf(byName.order_id!)).toBe("number");
    expect(protocolTypeOf(byName.order_id_2!)).toBe("number");
    expect(protocolTypeOf(byName.day_first!)).toBe("timestamp");
    expect(protocolTypeOf(byName.month_first!)).toBe("timestamp");
    expect(protocolTypeOf(byName.cree_le!)).toBe("timestamp");
    expect(protocolTypeOf(byName.paid!)).toBe("boolean");
    expect(byName.tags).toBe("Nullable(String)");

    const loaded = rows<Record<string, unknown>>(
      run(`SELECT * FROM up_project_1.orders ORDER BY order_id FORMAT JSONEachRow`),
    );
    expect(loaded).toHaveLength(3);
    expect(loaded[0]).toMatchObject({
      order_id: 1,
      order_id_2: 10,
      column_3: "x",
      zip: "00123",
      phone: "+4917012345",
      big: "12345678901234567890",
      huge: "123456789012345678901234",
      day_first: "2026-04-13 00:00:00",
      month_first: "2026-04-13 10:05:00",
      ambiguous: "03/04/2026",
      tags: "[1,2]",
    });
    expect(loaded[1]).toMatchObject({
      notes_from_system_users: 'it\'s "quoted"',
      zip: "02134",
      day_first: "2026-04-03 00:00:00",
      month_first: "2026-03-04 00:00:00",
    });
    expect(loaded[2]).toMatchObject({
      order_id_2: null,
      zip: null,
      month_first: null,
      day_first: null,
    });
  });

  it("loads the same file entirely as text on the retry, into a second table", () => {
    const { mapping, source } = mapFile("Orders.csv", CSV, {
      existingTables: ["orders"],
      asText: true,
    });
    expect(mapping.table).toBe("orders_2");
    run(`${createUploadTableSql("up_project_1", mapping)};
${insertUploadSql("up_project_1", mapping, source)}`);
    expect(tableColumns("orders_2").every(({ type }) => type === "Nullable(String)")).toBe(true);
    expect(run("SELECT count() FROM up_project_1.orders_2").trim()).toBe("3");
  });

  it("skips a header with a line break in quotes, and reads TSV the same way", () => {
    const csv = mapFile("multi.csv", '"first\nname",a,a\nAda,1,2\n');
    expect(csv.mapping.columns.map(({ name }) => name)).toEqual(["first_name", "a", "a_2"]);
    run(`${createUploadTableSql("up_project_1", csv.mapping)};
${insertUploadSql("up_project_1", csv.mapping, csv.source)}`);
    expect(rows(run("SELECT * FROM up_project_1.multi FORMAT JSONEachRow"))).toEqual([
      { first_name: "Ada", a: 1, a_2: 2 },
    ]);

    const tsv = mapFile("people.tsv", "id\tid\t\n1\t+4917012345\tx\n");
    expect(tsv.mapping.columns.map(({ name, textReason }) => [name, textReason ?? null])).toEqual([
      ["id", null],
      ["id_2", "leading-plus"],
      ["column_3", null],
    ]);
    run(`${createUploadTableSql("up_project_1", tsv.mapping)};
${insertUploadSql("up_project_1", tsv.mapping, tsv.source)}`);
    expect(rows(run("SELECT * FROM up_project_1.people FORMAT JSONEachRow"))).toEqual([
      { id: 1, id_2: "+4917012345", column_3: "x" },
    ]);
  });
});
