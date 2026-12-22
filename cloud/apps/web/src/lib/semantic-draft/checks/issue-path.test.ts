import { describe, expect, it } from "vitest";
import { describeIssuePath } from "./issue-path";

const contract = {
  datasets: [
    {
      name: "orders",
      dimensions: [{ name: "status", source: { kind: "column", column: "status" } }],
      measures: [
        { name: "revenue", filters: [{ kind: "comparison" }] },
        { name: "margin", kind: "derived", uses: [{ measure: "revenue", as: "r" }] },
      ],
      filters: [],
      relationships: [{ name: "customer" }],
    },
  ],
};

describe("describeIssuePath", () => {
  it("is null for the whole model", () => {
    expect(describeIssuePath(contract, "$")).toBeNull();
  });

  it("names datasets and their items", () => {
    expect(describeIssuePath(contract, "$.datasets[0]")).toBe("orders");
    expect(describeIssuePath(contract, "$.datasets[0].measures[0]")).toBe("orders › revenue");
    expect(describeIssuePath(contract, "$.datasets[0].relationships[0].to")).toBe(
      "orders › customer › to",
    );
  });

  it("numbers unnamed items and reads keys as words", () => {
    expect(describeIssuePath(contract, "$.datasets[0].measures[0].filters[0].right")).toBe(
      "orders › revenue › filter 1 › value",
    );
    expect(describeIssuePath(contract, "$.datasets[0].measures[1].uses[0].measure")).toBe(
      "orders › margin › input 1 › measure",
    );
    expect(describeIssuePath(contract, "$.datasets[0].dimensions[0].source.column")).toBe(
      "orders › status › source column",
    );
    expect(describeIssuePath(contract, "$.datasets[0].endpoint.tenant.column")).toBe(
      "orders › endpoint tenant column",
    );
    expect(describeIssuePath(contract, "$.datasets[0].timeField")).toBe("orders › time field");
  });

  it("falls back to numbers when the draft no longer matches the path", () => {
    expect(describeIssuePath(contract, "$.datasets[3].measures[1]")).toBe("dataset 4 › measure 2");
    expect(describeIssuePath(null, "$.datasets[0].name")).toBe("dataset 1 › name");
  });

  it("shows the rest of the path raw from the first part it can't read", () => {
    expect(describeIssuePath(contract, "$.datasets[0].my-field")).toBe("orders › my-field");
    expect(describeIssuePath(contract, "$.datasets[0].measures[0].values[0][1]")).toBe(
      "orders › revenue › value 1 › [1]",
    );
    expect(describeIssuePath(contract, "$[0]")).toBe("[0]");
  });

  it("reads top-level keys", () => {
    expect(describeIssuePath(contract, "$.version")).toBe("version");
  });
});
