import { describe, expect, it } from "vitest";
import {
  addableDatabaseError,
  makeDefault,
  normalizeSelection,
  selectionKey,
  selectionSummary,
  suggestedSelection,
  toggleDatabase,
} from "./database-selection";

const listed = [
  { name: "analytics", tables: 12 },
  { name: "crm", tables: 3 },
  { name: "default", tables: 0 },
];
const none = { database: "", databases: [] };

describe("choosing databases", () => {
  it("makes the first database checked the default, and keeps it first", () => {
    const one = toggleDatabase(none, "crm");
    expect(one).toEqual({ database: "crm", databases: ["crm"] });
    const two = toggleDatabase(one, "analytics");
    expect(two).toEqual({ database: "crm", databases: ["crm", "analytics"] });
    expect(makeDefault(two, "analytics")).toEqual({
      database: "analytics",
      databases: ["analytics", "crm"],
    });
  });

  it("moves the default when it is unchecked, and empties with the last one", () => {
    const two = { database: "crm", databases: ["crm", "analytics"] };
    expect(toggleDatabase(two, "crm")).toEqual({ database: "analytics", databases: ["analytics"] });
    expect(toggleDatabase({ database: "crm", databases: ["crm"] }, "crm")).toEqual(none);
  });

  it("stops at 20 databases", () => {
    const full = normalizeSelection({
      database: "d0",
      databases: Array.from({ length: 20 }, (_, i) => `d${i}`),
    });
    expect(toggleDatabase(full, "extra")).toBe(full);
    expect(addableDatabaseError(full, "extra")).toMatch(/at most 20/);
  });

  it("refuses system databases, duplicates and blanks by name", () => {
    const one = { database: "crm", databases: ["crm"] };
    expect(addableDatabaseError(one, "system")).toMatch(/system/);
    expect(addableDatabaseError(one, "crm")).toMatch(/Already/);
    expect(addableDatabaseError(one, " ")).toMatch(/Enter/);
    expect(addableDatabaseError(one, "billing")).toBeNull();
  });

  it("never pre-selects an empty server default", () => {
    // Re-test R3: the user's server default was `default`, with no tables.
    expect(suggestedSelection(listed, "default")).toEqual(none);
    expect(suggestedSelection(listed, "analytics")).toEqual({
      database: "analytics",
      databases: ["analytics"],
    });
    expect(suggestedSelection([listed[1]!, listed[2]!], null)).toEqual({
      database: "crm",
      databases: ["crm"],
    });
    expect(suggestedSelection([], "analytics")).toEqual(none);
  });

  it("summarises the choice", () => {
    expect(
      selectionSummary({ database: "analytics", databases: ["analytics", "crm"] }, listed),
    ).toBe("2 databases, 15 tables");
    expect(selectionSummary({ database: "crm", databases: ["crm"] }, listed)).toBe(
      "1 database, 3 tables",
    );
  });

  it("keys a selection the same however it was built", () => {
    expect(selectionKey({ database: "a", databases: ["b", "a"] })).toBe(
      selectionKey({ database: "a", databases: ["a", "b", "b"] }),
    );
  });
});
