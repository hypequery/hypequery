import { describe, expect, it } from "vitest";
import { measureIssueField } from "./measure-field-errors";

describe("measure error placement", () => {
  it("routes nested formula and dependency errors to the expression", () => {
    for (const suffix of ["expression.args[0]", "uses[1].measure"])
      expect(
        measureIssueField(
          { path: `$.datasets[1].measures[2].${suffix}`, message: "Invalid" },
          1,
          2,
        ),
      ).toBe("expression");
  });
  it("keeps other rows, datasets and noneditable errors in the summary", () => {
    for (const path of [
      "$.datasets[0].measures[2].field",
      "$.datasets[1].measures[20].name",
      "$.datasets[1].measures[2]",
      "$.datasets[1].measures[2].sql",
    ])
      expect(measureIssueField({ path, message: "Invalid" }, 1, 2)).toBeNull();
  });
  it("routes selection columns and percentile levels to their own fields", () => {
    for (const field of ["argField", "level", "name", "aggregation"])
      expect(
        measureIssueField({ path: `$.datasets[1].measures[2].${field}`, message: "Invalid" }, 1, 2),
      ).toBe(field);
  });
});
