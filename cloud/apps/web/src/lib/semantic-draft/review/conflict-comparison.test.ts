import { expect, it } from "vitest";
import type { DraftMergeConflict } from "./merge";
import {
  conflictChange,
  conflictComparisonRows,
  conflictLocation,
  conflictRowChange,
} from "./conflict-comparison";
const conflict: DraftMergeConflict = {
  id: "description",
  path: ["datasets", "trips", "measures", "trip_count", "description"],
  base: { present: true, value: "Trips" },
  draft: { present: true, value: "All trips" },
  published: { present: false },
};
it("uses dataset/member names and property labels rather than an internal path", () => {
  expect(conflictLocation(conflict)).toEqual({
    title: "trips.trip_count",
    kind: "Measure",
    property: "Description",
  });
  const row = conflictComparisonRows(conflict)[0]!;
  expect(row.label).toBe("Description");
  expect(row.draft!.text).toBe("All trips");
  expect(conflictRowChange(row, "draft")).toBe("modified");
  expect(conflictRowChange(row, "published")).toBe("removed");
});
it("distinguishes removal, null, empty lists, and unchanged object key order", () => {
  const value = { present: true, value: { roles: [], enabled: false, description: null } } as const;
  const rows = conflictComparisonRows({ ...conflict, base: value, draft: value });
  expect(rows.map((row) => row.draft!.text)).toEqual(["None", "No", "Not set"]);
  expect(conflictChange(value, { present: false })).toBe("removed");
  expect(
    conflictChange(value, {
      present: true,
      value: { description: null, enabled: false, roles: [] },
    }),
  ).toBe("unchanged");
});
it("flattens nested policy and filter values into readable properties without losing either side", () => {
  const value = {
    present: true,
    value: {
      endpoint: { access: { roles: ["finance", "admin"] } },
      filters: [{ field: "status", operator: "eq", value: "paid" }],
    },
  } as const;
  const rows = conflictComparisonRows({ ...conflict, base: value, draft: value });
  expect(rows.map((row) => row.label)).toContain("API › Access › Roles");
  expect(rows.find((row) => row.label === "API › Access › Roles")!.draft!.text).toBe(
    "finance, admin",
  );
  expect(rows.find((row) => row.label.endsWith("Source column"))!.draft!.text).toBe("status");
  expect(rows.every((row) => !row.draft?.text.includes("[object Object]"))).toBe(true);
});
it("does not label an absent field as removed when it never existed in the base", () => {
  const rows = conflictComparisonRows({
    ...conflict,
    base: { present: false },
    draft: { present: true, value: { name: "trip_count" } },
    published: { present: true, value: { name: "trip_count", label: "Trips" } },
  });
  const label = rows.find((row) => row.label === "Label")!;
  expect(conflictRowChange(label, "draft")).toBe("unchanged");
  expect(conflictRowChange(label, "published")).toBe("added");
});
