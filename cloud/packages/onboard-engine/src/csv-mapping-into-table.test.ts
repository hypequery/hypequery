import { describe, expect, it } from "vitest";

import { uploadColumnNames, uploadStructureMismatch } from "./csv-header";
import {
  CsvMappingError,
  createUploadTableSql,
  insertUploadSql,
  mapCsvUpload,
  mapUploadIntoTable,
  uploadDateOrder,
  type UploadTableColumn,
} from "./csv-mapping";

const source = ({ format, structure }: { format: string; structure?: string }) =>
  `s3('k', '${format}'${structure ? `, '${structure}'` : ""})`;

/** The new file, mapped as a new table would be. */
function file(header: string[], types: string[], samples?: Map<number, (string | null)[]>) {
  return mapCsvUpload({
    filename: "orders-march.csv",
    header,
    columns: types.map((type, index) => ({ name: `c${index + 1}`, type })),
    ...(samples ? { samples } : {}),
  });
}

const ORDERS: UploadTableColumn[] = [
  { name: "order_id", type: "Nullable(Int64)", asText: false },
  { name: "customer", type: "Nullable(String)", asText: false },
  { name: "ordered_on", type: "Nullable(Date)", asText: false },
];

describe("uploadColumnNames", () => {
  it("names a header exactly as mapCsvUpload does", () => {
    const header = ["Order ID", "Customer", "order id", "", "2026 total"];
    const mapped = file(
      header,
      header.map(() => "Nullable(String)"),
    );
    expect(uploadColumnNames(header)).toEqual(mapped.columns.map((column) => column.name));
  });
});

describe("uploadStructureMismatch", () => {
  it("matches the same columns in any order", () => {
    expect(uploadStructureMismatch(["b", "a"], ["a", "b"])).toBeNull();
  });

  it("names what's missing and what's extra", () => {
    expect(uploadStructureMismatch(["a", "c"], ["a", "b"])).toEqual({
      missing: ["b"],
      extra: ["c"],
    });
  });
});

describe("mapUploadIntoTable", () => {
  it("reads the file's columns by name with the table's types", () => {
    // Reordered, and inferred differently from the table.
    const read = file(
      ["Customer", "Ordered on", "Order ID"],
      ["Nullable(String)", "Nullable(Date)", "Nullable(Float64)"],
    );
    const mapping = mapUploadIntoTable({ file: read, table: "orders", columns: ORDERS });
    expect(mapping.table).toBe("orders");
    expect(mapping.columns.map((c) => [c.name, c.position, c.type])).toEqual([
      ["order_id", 3, "Nullable(Int64)"],
      ["customer", 1, "Nullable(String)"],
      ["ordered_on", 2, "Nullable(Date)"],
    ]);
    const insert = insertUploadSql("up_x", mapping, source);
    expect(insert).toContain("(`order_id`, `customer`, `ordered_on`) SELECT c3, c1, c2");
    // The structure names the file's columns in the file's order.
    expect(insert).toContain("'c1 Nullable(String), c2 Nullable(Date), c3 Nullable(Int64)'");
  });

  it("refuses a file whose columns differ, naming them", () => {
    const read = file(
      ["Order ID", "Customer", "Total"],
      ["Nullable(Int64)", "Nullable(String)", "Nullable(Float64)"],
    );
    expect(() => mapUploadIntoTable({ file: read, table: "orders", columns: ORDERS })).toThrow(
      /match table orders: it has no "ordered_on" and it adds "total"/,
    );
  });

  it("refuses a file with an extra column of a repeated name", () => {
    const read = file(
      ["Order ID", "Customer", "Ordered on", "Customer"],
      ["Nullable(Int64)", "Nullable(String)", "Nullable(Date)", "Nullable(String)"],
    );
    try {
      mapUploadIntoTable({ file: read, table: "orders", columns: ORDERS });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(CsvMappingError);
      expect((error as CsvMappingError).code).toBe("structure-mismatch");
    }
  });

  it("refuses values a number column would change", () => {
    const read = file(
      ["Order ID", "Customer", "Ordered on"],
      ["Nullable(Int64)", "Nullable(String)", "Nullable(Date)"],
      new Map([[1, ["00123", "00124"]]]),
    );
    expect(() => mapUploadIntoTable({ file: read, table: "orders", columns: ORDERS })).toThrow(
      expect.objectContaining({ code: "type-mismatch" }),
    );
  });

  it("loads anything into a text column", () => {
    const columns: UploadTableColumn[] = [
      { name: "order_id", type: "Nullable(String)", asText: true },
      ORDERS[1]!,
      ORDERS[2]!,
    ];
    const read = file(
      ["Order ID", "Customer", "Ordered on"],
      ["Nullable(Int64)", "Nullable(String)", "Nullable(Date)"],
      new Map([[1, ["00123"]]]),
    );
    const mapping = mapUploadIntoTable({ file: read, table: "orders", columns });
    expect(mapping.columns[0]).toMatchObject({ type: "Nullable(String)", asText: true });
  });

  it("reads dates in the table's order, and refuses an order that contradicts it", () => {
    const monthFirstTable = ORDERS.map((column) =>
      column.name === "ordered_on"
        ? { ...column, monthFirst: true, dateOrder: "monthFirst" as const }
        : column,
    );
    const dayFirstTable = ORDERS.map((column) =>
      column.name === "ordered_on" ? { ...column, dateOrder: "dayFirst" as const } : column,
    );
    // The file's dates don't settle the order: the table's decides.
    const ambiguous = file(
      ["Order ID", "Customer", "Ordered on"],
      ["Nullable(Int64)", "Nullable(String)", "Nullable(Date)"],
      new Map([[3, ["03/04/2026"]]]),
    );
    expect(
      mapUploadIntoTable({ file: ambiguous, table: "orders", columns: monthFirstTable }).columns[2],
    ).toMatchObject({ type: "Nullable(Date)", monthFirst: true });
    expect(
      mapUploadIntoTable({ file: ambiguous, table: "orders", columns: dayFirstTable }).columns[2],
    ).not.toHaveProperty("monthFirst");

    const monthFirst = file(
      ["Order ID", "Customer", "Ordered on"],
      ["Nullable(Int64)", "Nullable(String)", "Nullable(Date)"],
      new Map([[3, ["04/13/2026"]]]),
    );
    const mapping = mapUploadIntoTable({
      file: monthFirst,
      table: "orders",
      columns: monthFirstTable,
    });
    expect(mapping.columns[2]).toMatchObject({ monthFirst: true });
    expect(() =>
      mapUploadIntoTable({ file: monthFirst, table: "orders", columns: dayFirstTable }),
    ).toThrow(/month-first dates, but table orders reads them day first/);

    // The other way round is the silent one: the month-first parser takes
    // 13/04/2026 (there is no month 13) and reads 05/06/2026 as 6 May.
    const dayFirst = file(
      ["Order ID", "Customer", "Ordered on"],
      ["Nullable(Int64)", "Nullable(String)", "Nullable(Date)"],
      new Map([[3, ["13/04/2026", "05/06/2026"]]]),
    );
    expect(() =>
      mapUploadIntoTable({ file: dayFirst, table: "orders", columns: monthFirstTable }),
    ).toThrow(/day-first dates, but table orders reads them month first/);
    expect(
      mapUploadIntoTable({ file: dayFirst, table: "orders", columns: dayFirstTable }).columns[2],
    ).not.toHaveProperty("monthFirst");
  });

  it("trusts only the file's own date order on a table uploaded before the order was recorded", () => {
    // An older month-first table's row didn't say so: no `monthFirst`, no `dateOrder`.
    const header = ["Order ID", "Customer", "Ordered on"];
    const types = ["Nullable(Int64)", "Nullable(String)", "Nullable(Date)"];
    const ambiguous = file(header, types, new Map([[3, ["03/04/2026"]]]));
    expect(() => mapUploadIntoTable({ file: ambiguous, table: "orders", columns: ORDERS })).toThrow(
      /table orders was uploaded before hypequery recorded its order/,
    );
    const monthFirst = file(header, types, new Map([[3, ["04/13/2026"]]]));
    expect(
      mapUploadIntoTable({ file: monthFirst, table: "orders", columns: ORDERS }).columns[2],
    ).toMatchObject({ monthFirst: true });
    const dayFirst = file(header, types, new Map([[3, ["13/04/2026"]]]));
    expect(
      mapUploadIntoTable({ file: dayFirst, table: "orders", columns: ORDERS }).columns[2],
    ).not.toHaveProperty("monthFirst");
    // ISO dates read the same either way.
    const iso = file(header, types, new Map([[3, ["2026-04-03"]]]));
    expect(
      mapUploadIntoTable({ file: iso, table: "orders", columns: ORDERS }).columns[2],
    ).not.toHaveProperty("monthFirst");
  });

  it("records each typed date column's order for later appends", () => {
    const header = ["Order ID", "Ordered on", "Shipped on", "Paid on"];
    const types = ["Nullable(Int64)", "Nullable(Date)", "Nullable(Date)", "Nullable(Date)"];
    const mapped = file(
      header,
      types,
      new Map([
        [2, ["04/13/2026"]],
        [3, ["13/04/2026"]],
        [4, ["2026-04-13"]],
      ]),
    );
    expect(mapped.columns.map(uploadDateOrder)).toEqual([
      undefined,
      "monthFirst",
      "dayFirst",
      "none",
    ]);
  });
});

describe("createUploadTableSql", () => {
  it("adds a quoted comment when asked", () => {
    const mapping = { table: "_hq_staging_ab", format: "CSV" as const, columns: [] };
    expect(
      createUploadTableSql(
        "up_x",
        {
          ...mapping,
          columns: [
            { position: 1, source: "a", name: "a", type: "Nullable(String)", asText: false },
          ],
        },
        { comment: "hq-upload:it's" },
      ),
    ).toMatch(/ORDER BY tuple\(\) COMMENT 'hq-upload:it\\'s'$/);
  });
});
