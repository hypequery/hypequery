import { describe, expect, it } from "vitest";
import type { SemanticDiff, ItemChange } from "./diff";
import { rowChangesOf } from "./row-changes";

const change = (overrides: Partial<ItemChange>): ItemChange => ({
  change: "modified",
  item: "measure",
  dataset: "trips",
  name: "x",
  path: "",
  breaking: false,
  reasons: [],
  widensAccess: false,
  accessNotes: [],
  fields: [],
  ...overrides,
});
const diff = (changes: ItemChange[]) => ({ changes }) as unknown as SemanticDiff;

describe("row changes against Production", () => {
  it("marks added and edited rows, and lists removed ones, per table", () => {
    const rows = rowChangesOf(
      diff([
        change({ change: "added", name: "paid_trip_count" }),
        change({ change: "modified", name: "fare" }),
        change({ change: "removed", name: "trip_count" }),
        change({ change: "removed", item: "dimension", name: "zone" }),
        change({ change: "added", dataset: "other", name: "elsewhere" }),
      ]),
      "trips",
    );
    expect(rows.measure.status("paid_trip_count")).toBe("added");
    expect(rows.measure.status("fare")).toBe("modified");
    expect(rows.measure.status("distance")).toBeUndefined();
    expect(rows.measure.status("elsewhere")).toBeUndefined();
    expect(rows.measure.removed).toEqual(["trip_count"]);
    expect(rows.dimension.removed).toEqual(["zone"]);
    expect(rows.filter.removed).toEqual([]);
  });

  it("marks every row of a dataset new in the draft as added", () => {
    const rows = rowChangesOf(
      diff([change({ change: "added", item: "dataset", name: "trips" })]),
      "trips",
    );
    expect(rows.measure.status("anything")).toBe("added");
    expect(rows.dimension.status("pickup_zone")).toBe("added");
  });
});
