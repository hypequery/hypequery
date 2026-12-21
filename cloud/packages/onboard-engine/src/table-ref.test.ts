import { describe, expect, it } from "vitest";
import {
  databaseOf,
  isSafeSource,
  parseSource,
  quoteTable,
  resolveTableName,
  schemaDatabases,
  sourceOf,
  tableNameOf,
} from "./table-ref";

describe("table references across databases (decision 0018)", () => {
  it("quotes a bare source exactly as before and a qualified one part by part", () => {
    expect(quoteTable("orders")).toBe("`orders`");
    expect(quoteTable("hq_retail.orders")).toBe("`hq_retail`.`orders`");
    for (const unsafe of ["a.b.c", "bad table", "x`; DROP", "crm.", ".orders", ""])
      expect(() => quoteTable(unsafe)).toThrow("Unsupported identifier");
    expect(() => quoteTable("a-b", () => new RangeError("nope"))).toThrow(RangeError);
  });

  it("parses, names and keys sources against the default database", () => {
    expect(parseSource("orders")).toEqual({ name: "orders" });
    expect(parseSource("crm.accounts")).toEqual({ database: "crm", name: "accounts" });
    expect(parseSource("crm.accounts.id")).toBeNull();
    expect(isSafeSource("crm.accounts")).toBe(true);
    expect(tableNameOf("crm.accounts")).toBe("accounts");
    expect(tableNameOf("accounts")).toBe("accounts");
    expect(sourceOf("analytics", "events", "analytics")).toBe("events");
    expect(sourceOf("crm", "accounts", "analytics")).toBe("crm.accounts");
    expect(databaseOf("events", "analytics")).toBe("analytics");
    expect(databaseOf("crm.accounts", "analytics")).toBe("crm");
    expect(schemaDatabases({ database: "analytics" })).toEqual(["analytics"]);
    expect(schemaDatabases({ database: "analytics", databases: ["analytics", "crm"] })).toEqual([
      "analytics",
      "crm",
    ]);
  });

  it("resolves metadata table names only within the allowed databases", () => {
    const allowed = ["analytics", "crm"];
    expect(resolveTableName("`analytics`.`daily`", "analytics", "analytics", allowed)).toBe(
      "daily",
    );
    expect(resolveTableName("daily", "crm", "analytics", allowed)).toBe("crm.daily");
    expect(resolveTableName("crm.daily", "analytics", "analytics", allowed)).toBe("crm.daily");
    expect(resolveTableName("billing.daily", "analytics", "analytics", allowed)).toBeUndefined();
    expect(resolveTableName("a.b.c", "analytics", "analytics", allowed)).toBeUndefined();
    expect(resolveTableName("", "analytics", "analytics", allowed)).toBeUndefined();
    expect(resolveTableName(undefined, "analytics", "analytics", allowed)).toBeUndefined();
  });
});
