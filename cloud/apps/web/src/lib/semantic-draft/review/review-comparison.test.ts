import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { diffContracts } from "./diff";
import { comparisonRows, reviewedItem } from "./review-comparison";

function contract(measures: unknown[]): ProtocolDeploymentContract {
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: "orders",
        tenant: { kind: "not-required" },
        dimensions: [],
        measures,
        filters: [],
        relationships: [],
        endpoint: { path: "/orders", access: { kind: "authenticated", roles: [], scopes: [] } },
      },
    ],
  } as unknown as ProtocolDeploymentContract;
}

describe("review comparison", () => {
  const revenue = {
    name: "revenue",
    aggregation: "sum",
    field: "amount",
    filters: [],
    label: "Revenue",
  };
  it("shows unchanged context and highlights only changed properties", () => {
    const before = contract([revenue]);
    const after = contract([{ ...revenue, aggregation: "avg" }]);
    const change = diffContracts(before, after).changes[0]!;
    expect(comparisonRows(before, after, change)).toContainEqual({
      field: "aggregation",
      before: "sum",
      after: "avg",
      changed: true,
    });
    expect(comparisonRows(before, after, change)).toContainEqual({
      field: "label",
      before: "Revenue",
      after: "Revenue",
      changed: false,
    });
  });
  it.each(["added", "removed"] as const)("includes full property details for %s items", (kind) => {
    const before = contract(kind === "added" ? [] : [revenue]);
    const after = contract(kind === "added" ? [revenue] : []);
    const change = diffContracts(before, after).changes[0]!;
    expect(change.fields).toHaveLength(0);
    expect(comparisonRows(before, after, change)).toContainEqual({
      field: "field",
      before: kind === "removed" ? "amount" : undefined,
      after: kind === "added" ? "amount" : undefined,
      changed: true,
    });
    expect(reviewedItem(kind === "added" ? before : after, change)).toBeUndefined();
  });
  it("keeps dataset properties separate from child collections", () => {
    const before = contract([revenue]);
    const after = {
      ...before,
      datasets: before.datasets.map((dataset) => ({
        ...dataset,
        endpoint: { ...dataset.endpoint!, path: "/new-orders" },
      })),
    };
    const change = diffContracts(before, after).changes[0]!;
    const rows = comparisonRows(before, after, change);
    expect(rows).toContainEqual({
      field: "endpoint.path",
      before: "/orders",
      after: "/new-orders",
      changed: true,
    });
    expect(rows.some((row) => row.field === "measures")).toBe(false);
  });
});
