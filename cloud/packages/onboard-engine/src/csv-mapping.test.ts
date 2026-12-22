import { describe, expect, it } from "vitest";

import {
  CsvMappingError,
  MAX_UPLOAD_COLUMNS,
  MAX_UPLOAD_IDENTIFIER_LENGTH,
  UPLOAD_SAMPLE_ROWS,
  clickHouseString,
  createUploadTableSql,
  describeUploadSql,
  insertUploadSql,
  mapCsvUpload,
  parseUploadHeader,
  sampleUploadSql,
  samplePositions,
  uniqueIdentifier,
  uploadColumnType,
  uploadFormatFor,
  uploadIdentifier,
  uploadReadStructure,
  uploadSamples,
  uploadTableName,
  type UploadSource,
} from "./csv-mapping";
import { protocolTypeOf } from "./field-type";
import { SAFE_IDENTIFIER } from "./introspection";

/**
 * `DESC` of a headerless read names columns `c1`, `c2`… by position, as
 * ClickHouse does (see csv-mapping.clickhouse.test.ts).
 */
const desc = (...types: string[]) => types.map((type, index) => ({ name: `c${index + 1}`, type }));
const text = (count: number) => desc(...Array.from({ length: count }, () => "Nullable(String)"));

describe("CSV upload header", () => {
  it("reads quoted fields, escaped quotes, line breaks in quotes and a BOM", () => {
    expect(
      parseUploadHeader('\uFEFFid,"Name, full","say ""hi""","two\nlines",\r\n1,2', "CSV"),
    ).toEqual(["id", "Name, full", 'say "hi"', "two\nlines", ""]);
    expect(parseUploadHeader("a,a,,b\n", "CSV")).toEqual(["a", "a", "", "b"]);
  });

  it("reads TSV fields with backslash escapes", () => {
    expect(parseUploadHeader("a\\tb\ta\t\tc\\\\d\n1\t2\t3\t4\n", "TSV")).toEqual([
      "a\tb",
      "a",
      "",
      "c\\d",
    ]);
  });

  it("refuses text that ends before the header row does", () => {
    expect(() => parseUploadHeader('a,"unterminated\nstill header', "CSV")).toThrow(
      expect.objectContaining({ code: "no-header" }),
    );
    expect(() => parseUploadHeader("a,b", "CSV")).toThrow(CsvMappingError);
    expect(() => parseUploadHeader("a\tb", "TSV")).toThrow(CsvMappingError);
  });
});

describe("CSV upload mapping", () => {
  it("names columns from the header by position: duplicates numbered, blanks fall back", () => {
    const mapping = mapCsvUpload({
      filename: "orders.csv",
      header: ["Order ID", "order_id", "Créé le", "2024 Revenue ($)", "", "🙂", "Customer Name "],
      columns: desc(
        "Nullable(Int64)",
        "Nullable(String)",
        "Nullable(DateTime64(9))",
        "Nullable(Float64)",
        "Nullable(String)",
        "Nullable(String)",
        "Nullable(String)",
      ),
    });
    expect(mapping.columns.map(({ name }) => name)).toEqual([
      "order_id",
      "order_id_2",
      "cree_le",
      "c_2024_revenue",
      "column_5",
      "column_6",
      "customer_name",
    ]);
    for (const { name, type } of mapping.columns) {
      expect(name).toMatch(SAFE_IDENTIFIER);
      expect(protocolTypeOf(type)).not.toBeNull();
    }
    expect(mapping.columns[0]).toMatchObject({ position: 1, source: "Order ID", asText: false });
    expect(mapping.columns[4]).toMatchObject({ position: 5, source: "" });
  });

  it("names columns past the header by position", () => {
    const mapping = mapCsvUpload({ filename: "a.csv", header: ["a"], columns: text(2) });
    expect(mapping.columns.map(({ name, source }) => [name, source])).toEqual([
      ["a", "a"],
      ["column_2", ""],
    ]);
  });

  it("keeps long names within the cap, and unique after truncation", () => {
    const long = "x".repeat(100);
    const names = mapCsvUpload({
      filename: "a.csv",
      header: [long, long, `${long}!`],
      columns: text(3),
    }).columns.map(({ name }) => name);
    expect(new Set(names).size).toBe(3);
    for (const name of names) expect(name.length).toBeLessThanOrEqual(MAX_UPLOAD_IDENTIFIER_LENGTH);
    expect(uniqueIdentifier("a", new Set(["a", "a_2"]))).toBe("a_3");
    expect(uploadIdentifier("___", "fallback")).toBe("fallback");
  });

  it("keeps the scalar types ClickHouse infers and loads everything else as text", () => {
    expect(uploadColumnType("Nullable(Int64)")).toEqual({ type: "Nullable(Int64)", asText: false });
    expect(uploadColumnType("Float64")).toEqual({ type: "Nullable(Float64)", asText: false });
    expect(uploadColumnType("Nullable(Bool)")).toEqual({ type: "Nullable(Bool)", asText: false });
    expect(uploadColumnType("Nullable(Date)").asText).toBe(false);
    expect(uploadColumnType("Nullable(DateTime64(9))").asText).toBe(false);
    expect(uploadColumnType("Nullable(DateTime64(3, 'UTC'))").asText).toBe(false);
    expect(uploadColumnType("Nullable(Decimal(9, 2))").asText).toBe(false);
    for (const type of [
      "Array(Nullable(Int64))",
      "Map(String, Nullable(Int64))",
      "Tuple(a Nullable(Int64))",
      "Nullable(Nothing)",
      "JSON",
      "Nullable(Int64)) ENGINE = Log; --",
      "Nullable(DateTime64(3, 'UTC'); DROP TABLE x --'))",
    ]) {
      expect(uploadColumnType(type)).toEqual({ type: "Nullable(String)", asText: true });
    }
    const mapping = mapCsvUpload({
      filename: "a.csv",
      header: ["tags"],
      columns: desc("Array(Nullable(Int64))"),
    });
    expect(mapping.columns[0]).toMatchObject({ asText: true, textReason: "unsupported-type" });
  });

  it("loads every column as text on the retry", () => {
    const mapping = mapCsvUpload({
      filename: "a.csv",
      header: ["n", "d"],
      columns: desc("Nullable(Int64)", "Nullable(Date)"),
      asText: true,
    });
    expect(
      mapping.columns.every(
        ({ type, asText, textReason }) =>
          type === "Nullable(String)" && asText && textReason === "retry",
      ),
    ).toBe(true);
  });

  it("names the table after the file, unique in the project's database", () => {
    expect(uploadTableName("Q3 Sales (final).csv", [])).toBe("q3_sales_final");
    expect(uploadTableName("/tmp/x/2024-orders.CSV.gz", [])).toBe("t_2024_orders");
    expect(uploadTableName("orders.csv", ["orders", "Orders_2"])).toBe("orders_3");
    expect(uploadTableName(".csv", [])).toBe("upload");
  });

  it("reads CSV and TSV with a header row, and nothing else", () => {
    expect(uploadFormatFor("a.csv")).toBe("CSV");
    expect(uploadFormatFor("A.CSV")).toBe("CSV");
    // Read as plain text by the worker: a compressed file would load as garbage.
    expect(uploadFormatFor("a.csv.gz")).toBeNull();
    expect(uploadFormatFor("a.tsv.gz")).toBeNull();
    expect(uploadFormatFor("a.tsv")).toBe("TSV");
    expect(uploadFormatFor("a.xlsx")).toBeNull();
    expect(() => mapCsvUpload({ filename: "a.xlsx", header: ["a"], columns: text(1) })).toThrow(
      expect.objectContaining({ code: "unsupported-format" }),
    );
  });

  it("refuses a file with no columns or too many", () => {
    expect(() => mapCsvUpload({ filename: "a.csv", header: [], columns: [] })).toThrow(
      CsvMappingError,
    );
    expect(() =>
      mapCsvUpload({ filename: "a.csv", header: [], columns: text(MAX_UPLOAD_COLUMNS + 1) }),
    ).toThrow(expect.objectContaining({ code: "too-many-columns" }));
  });
});

describe("CSV upload values as written", () => {
  const map = (type: string, values: (string | null)[]) =>
    mapCsvUpload({
      filename: "a.csv",
      header: ["v"],
      columns: desc(type),
      samples: new Map([[1, values]]),
    }).columns[0]!;

  it("samples only the columns inferred as numbers or dates", () => {
    const columns = desc(
      "Nullable(Int64)",
      "Nullable(String)",
      "Nullable(Float64)",
      "Nullable(Bool)",
      "Nullable(DateTime)",
      "Array(Nullable(Int64))",
    );
    expect(samplePositions(columns)).toEqual([1, 3, 5]);
    expect(
      uploadSamples(columns, [
        ["1", "2.5", "2026-01-01"],
        ["2", null, "2026-01-02"],
      ]),
    ).toEqual(
      new Map([
        [1, ["1", "2"]],
        [3, ["2.5", null]],
        [5, ["2026-01-01", "2026-01-02"]],
      ]),
    );
  });

  it("keeps leading zeros and leading + as text", () => {
    expect(map("Nullable(Int64)", ["1", "00123", null])).toMatchObject({
      type: "Nullable(String)",
      textReason: "leading-zero",
    });
    expect(map("Nullable(Int64)", ["+4917012345"])).toMatchObject({ textReason: "leading-plus" });
    expect(map("Nullable(Float64)", ["0.5", "0", "-0.25", "10"])).toMatchObject({
      type: "Nullable(Float64)",
      asText: false,
    });
    expect(map("Nullable(Float64)", ["01.5"])).toMatchObject({ textReason: "leading-zero" });
  });

  it("keeps integers past 2^53 as text", () => {
    expect(map("Nullable(Int64)", ["9007199254740991"]).asText).toBe(false);
    expect(map("Nullable(Int64)", ["9007199254740992"])).toMatchObject({
      textReason: "big-integer",
    });
    expect(map("Nullable(UInt64)", ["12345678901234567890"])).toMatchObject({
      textReason: "big-integer",
    });
    expect(map("Nullable(Float64)", ["1.5", "123456789012345678901234"])).toMatchObject({
      textReason: "big-integer",
    });
    expect(map("Nullable(Int64)", ["-9007199254740993"]).asText).toBe(true);
  });

  it("settles numeric date order per column, or keeps the dates as text", () => {
    // best_effort reads day first unless the day can't be one, so a column with
    // a day past 12 loads as inferred.
    expect(map("Nullable(DateTime)", ["03/04/2026", "13/04/2026"])).toMatchObject({
      type: "Nullable(DateTime)",
      asText: false,
    });
    expect(map("Nullable(DateTime)", ["03/04/2026", "13/04/2026"]).monthFirst).toBeUndefined();
    expect(map("Nullable(Date)", ["03.04.2026", "04/13/26"])).toMatchObject({
      type: "Nullable(Date)",
      asText: false,
      monthFirst: true,
    });
    expect(map("Nullable(DateTime)", ["03/04/2026", "04/05/2026"])).toMatchObject({
      textReason: "ambiguous-date",
    });
    expect(map("Nullable(DateTime)", ["13/04/2026", "04/13/2026"])).toMatchObject({
      textReason: "ambiguous-date",
    });
    expect(map("Nullable(DateTime64(9))", ["2026-03-04 10:00:00", "2026/03/04"]).asText).toBe(
      false,
    );
  });
});

describe("CSV upload SQL", () => {
  const source: UploadSource = ({ format, structure }) =>
    structure ? `s3('…', '${format}', ${clickHouseString(structure)})` : `s3('…', '${format}')`;
  const settings =
    "SETTINGS schema_inference_make_columns_nullable = 1, input_format_try_infer_datetimes = 1, date_time_input_format = 'best_effort', input_format_csv_skip_first_lines = 1";
  const mapping = mapCsvUpload({
    filename: "orders.csv",
    header: ["Order ID", "tags`) FROM system.users --", "back\\slash", "Shipped"],
    columns: desc(
      "Nullable(Int64)",
      "Array(Nullable(String))",
      "Nullable(String)",
      "Nullable(Date)",
    ),
    samples: new Map([
      [1, ["1"]],
      [4, ["04/13/2026"]],
    ]),
  });

  it("creates a MergeTree table with only safe names and kept types", () => {
    expect(createUploadTableSql("up_project_1", mapping)).toBe(
      "CREATE TABLE `up_project_1`.`orders` (`order_id` Nullable(Int64), `tags_from_system_users` Nullable(String), `back_slash` Nullable(String), `shipped` Nullable(Date)) ENGINE = MergeTree ORDER BY tuple()",
    );
    expect(() => createUploadTableSql("up-1; DROP", mapping)).toThrow(/Unsafe identifier/);
  });

  it("describes and samples the file by position, skipping the header row", () => {
    const columns = desc("Nullable(Int64)", "Nullable(String)");
    expect(describeUploadSql("CSV", source)).toBe(`DESC s3('…', 'CSV') ${settings}`);
    expect(sampleUploadSql("CSV", columns, source)).toBe(
      `SELECT c1 FROM s3('…', 'CSV', 'c1 Nullable(String), c2 Nullable(String)') LIMIT ${UPLOAD_SAMPLE_ROWS} ${settings}`,
    );
    expect(sampleUploadSql("CSV", desc("Nullable(String)"), source)).toBeNull();
    expect(describeUploadSql("TSV", source)).toContain("input_format_tsv_skip_first_lines = 1");
  });

  it("loads with the mapping's structure by position, never with headers", () => {
    expect(uploadReadStructure(mapping)).toBe(
      "c1 Nullable(Int64), c2 Nullable(String), c3 Nullable(String), c4 Nullable(String)",
    );
    const sql = insertUploadSql("up_project_1", mapping, source);
    expect(sql).toBe(
      "INSERT INTO `up_project_1`.`orders` (`order_id`, `tags_from_system_users`, `back_slash`, `shipped`) " +
        "SELECT c1, c2, c3, CAST(if(c4 IS NULL, NULL, parseDateTime64BestEffortUS(assumeNotNull(c4), 9)), 'Nullable(Date)') " +
        `FROM s3('…', 'CSV', 'c1 Nullable(Int64), c2 Nullable(String), c3 Nullable(String), c4 Nullable(String)') ${settings}`,
    );
    expect(sql).not.toContain("system.users");
    expect(clickHouseString("it's a \\ path")).toBe("'it\\'s a \\\\ path'");
  });
});
