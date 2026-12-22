import { describe, expect, it } from "vitest";
import { reachesOnlyAllowedDatasets } from "./relationship-references";

const orders = {
  name: "orders",
  relationships: [
    { name: "customer", target: "customers" },
    { name: "product", target: "products" },
  ],
} as never;
const allowed = new Set(["orders", "products"]);

describe("embedded relationship references", () => {
  it("allows local fields and joins to allowed datasets", () => {
    expect(
      reachesOnlyAllowedDatasets(
        orders,
        { dimensions: ["status", "product.category"], measures: ["revenue"] },
        allowed,
      ),
    ).toBe(true);
  });

  it.each([
    ["a joined dimension", { dimensions: ["customer.email"] }],
    ["a joined measure", { measures: ["customer.customerCount"] }],
    ["ordering by a joined field", { orderBy: [{ field: "customer.email", direction: "asc" }] }],
    [
      "a joined filter",
      {
        filters: [
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "customer.plan" },
            right: { kind: "literal", value: "pro" },
          },
        ],
      },
    ],
    [
      "a joined reference nested in a logical filter",
      {
        filters: [
          {
            kind: "logical",
            operator: "not",
            operand: {
              kind: "comparison",
              operator: "eq",
              left: { kind: "reference", name: "customer.plan" },
              right: { kind: "literal", value: "pro" },
            },
          },
        ],
      },
    ],
    ["a name that isn't a relationship", { dimensions: ["nobody.email"] }],
    [
      "a joined grain of a nested calculation",
      {
        calculations: [
          { name: "n", nested: { measure: "revenue", grain: ["customer.plan"], then: "avg" } },
        ],
      },
    ],
  ])("refuses %s outside the permission set", (_, body) => {
    expect(reachesOnlyAllowedDatasets(orders, body, allowed)).toBe(false);
  });
});
