import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import {
  assistantDependentLabels,
  dimensionDependents,
  editorDependentLabels,
  expressionReferences,
} from "./dimension-dependencies";

const reference = (name: string) => ({ kind: "reference", name }) as const;
const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      timeField: "status",
      tenant: { kind: "required", field: "status" },
      defaults: { dimensions: ["status"] },
      dimensions: [{ name: "status" }],
      measures: [
        { name: "states", aggregation: "countDistinct", field: "status", filters: [] },
        {
          name: "paid",
          aggregation: "count",
          field: "id",
          filters: [
            {
              kind: "comparison",
              operator: "eq",
              left: reference("status"),
              right: { kind: "literal", value: "paid" },
            },
            { kind: "comparison", operator: "isNotNull", left: reference("status") },
          ],
        },
      ],
      filters: [
        { name: "status", field: "status", operators: ["eq"] },
        { name: "state", field: "status", operators: ["in"] },
      ],
      relationships: [{ name: "self", target: "orders", from: "status", to: "id" }],
    },
    {
      name: "shipments",
      source: "shipments",
      tenant: { kind: "not-required" },
      defaults: { dimensions: ["order.status"] },
      dimensions: [],
      measures: [],
      filters: [],
      relationships: [{ name: "order", target: "orders", from: "orderStatus", to: "status" }],
    },
  ],
} as unknown as ProtocolDeploymentContract;

describe("dimensionDependents", () => {
  it("lists everything that names a dimension once, for both surfaces", () => {
    const dependents = dimensionDependents(contract, "orders", "status");
    expect(dependents).toEqual([
      { kind: "defaults" },
      { kind: "timeField" },
      { kind: "tenantKey" },
      { kind: "filter", name: "state" },
      { kind: "measure", name: "states" },
      { kind: "measure", name: "paid" },
      { kind: "relationship", name: "self" },
      { kind: "incoming", name: "shipments.order" },
      { kind: "crossDefaults", name: "shipments" },
    ]);
    expect(assistantDependentLabels(dependents).join(", ")).toBe(
      'filter "state", the time field, the tenant key, the default dimensions, relationship "self", relationship "shipments.order", the default dimensions of "shipments", measure "states", measure "paid"',
    );
    expect(editorDependentLabels(dependents).join(", ")).toBe(
      "default dimensions, time field, filter state, measure states, measure paid, relationship self, shipments.order, shipments default dimensions, tenant key",
    );
  });

  it("reads a measure filter's reference as a filter of that name when one shadows it", () => {
    const shadowed = structuredClone(contract) as unknown as {
      datasets: { filters: unknown[]; measures: { filters: unknown[] }[] }[];
    };
    shadowed.datasets[0]!.filters = [{ name: "status", field: "other", operators: ["eq"] }];
    shadowed.datasets[0]!.measures[0]!.filters = [];
    const names = dimensionDependents(
      shadowed as unknown as ProtocolDeploymentContract,
      "orders",
      "status",
    ).map((dependent) => `${dependent.kind}:${dependent.name ?? ""}`);
    expect(names).toContain("measure:states");
    expect(names).not.toContain("measure:paid");
  });

  it("collects every reference of an expression", () => {
    expect(
      expressionReferences({
        kind: "logical",
        operator: "and",
        operands: [
          { kind: "comparison", operator: "isNull", left: reference("a") },
          {
            kind: "comparison",
            operator: "eq",
            left: reference("b"),
            right: { kind: "literal", value: 1 },
          },
        ],
      } as never),
    ).toEqual(["a", "b"]);
  });
});
