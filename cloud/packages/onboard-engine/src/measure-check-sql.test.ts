import type { ProtocolDatasetMeasure, ProtocolExpression } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import type { DiscoveredTable } from "./introspection";
import { measureRowsFrom, sampleOf } from "./measure-check-sql";
import type { Dataset } from "./measure-check-types";

const dataset = {
  name: "customers",
  source: "customers",
  tenant: { kind: "not-required" },
  dimensions: [],
  filters: [],
  measures: [],
  relationships: [],
} as unknown as Dataset;

const measureWith = (...filters: ProtocolExpression[]) =>
  ({
    name: "churned",
    aggregation: "countDistinct",
    field: "tenant_id",
    filters,
  }) as unknown as ProtocolDatasetMeasure;

const left = { kind: "reference", name: "churned_at" } as const;

describe("measure-check fixed filters", () => {
  it("renders null checks as IS NULL and IS NOT NULL", () => {
    expect(
      measureRowsFrom(
        dataset,
        measureWith({ kind: "comparison", operator: "isNotNull", left } as ProtocolExpression),
        "FROM `customers`",
      ),
    ).toBe("FROM `customers` WHERE (`churned_at` IS NOT NULL)");
    expect(
      measureRowsFrom(
        dataset,
        measureWith({ kind: "comparison", operator: "isNull", left } as ProtocolExpression),
        "FROM `customers` AS t",
        "t.",
      ),
    ).toBe("FROM `customers` AS t WHERE (t.`churned_at` IS NULL)");
  });

  it("still renders value comparisons alongside them", () => {
    expect(
      measureRowsFrom(
        dataset,
        measureWith(
          { kind: "comparison", operator: "isNotNull", left } as ProtocolExpression,
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "plan" },
            right: { kind: "literal", value: "pro" },
          } as ProtocolExpression,
        ),
        "FROM `customers`",
      ),
    ).toBe("FROM `customers` WHERE (`churned_at` IS NOT NULL) AND (`plan` = 'pro')");
  });
});

describe("measure-check sample boundary", () => {
  const table = {
    name: "orders",
    supported: true,
    comment: "",
    engine: "MergeTree",
    sortingKey: "tenant, id",
    columns: [
      { name: "tenant", type: "String", comment: "", supported: true },
      { name: "id", type: "UInt64", comment: "", supported: true },
    ],
  } as DiscoveredTable;

  // A table smaller than the sample has no 10,000th row. Before ClickHouse 26 an empty
  // scalar subquery of Tuple type is an error, so the boundary must always return a row.
  it("reads the boundary key through an aggregate, which returns a row on any table", () => {
    expect(sampleOf(table)?.with).toBe(
      "WITH (SELECT tuple(any(hq_k), count()) FROM (SELECT tuple(`tenant`, `id`) AS hq_k FROM `orders` ORDER BY `tenant`, `id` LIMIT 1 OFFSET 9999)) AS hq_s, hq_s.1 AS hq_b, hq_s.2 = 0 AS hq_all",
    );
  });

  it("takes the boundary among the rows a measure counts, when asked", () => {
    expect(sampleOf(table, "`tenant` = 'acme'", "(`id` > 5) AND isNotNull(`id`)")?.with).toBe(
      "WITH (SELECT tuple(any(hq_k), count()) FROM (SELECT tuple(`tenant`, `id`) AS hq_k FROM `orders` WHERE `tenant` = 'acme' AND (`id` > 5) AND isNotNull(`id`) ORDER BY `tenant`, `id` LIMIT 1 OFFSET 9999)) AS hq_s, hq_s.1 AS hq_b, hq_s.2 = 0 AS hq_all",
    );
  });

  it("keeps the tenant filter inside the boundary subquery", () => {
    const sample = sampleOf(table, "`tenant` = 'acme'");
    expect(sample?.with).toBe(
      "WITH (SELECT tuple(any(hq_k), count()) FROM (SELECT tuple(`tenant`, `id`) AS hq_k FROM `orders` WHERE `tenant` = 'acme' ORDER BY `tenant`, `id` LIMIT 1 OFFSET 9999)) AS hq_s, hq_s.1 AS hq_b, hq_s.2 = 0 AS hq_all",
    );
    expect(sample?.with).not.toMatch(
      /\(SELECT tuple\([^)]*\) FROM [^)]*LIMIT 1 OFFSET \d+\) AS hq_b/,
    );
    // A small table is read whole: hq_all short-circuits the default boundary.
    expect(sample?.predicate).toBe(
      "(hq_all OR (`tenant` < hq_b.1) OR (`tenant` = hq_b.1 AND `id` <= hq_b.2))",
    );
  });
});
