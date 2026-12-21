import { createQueryBuilder } from "@hypequery/clickhouse";
import { createPortableSemanticRuntime } from "@hypequery/datasets";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";

const endpoint = (dataset: string) => ({
  access: { kind: "public" },
  tenant: { kind: "not-required" },
  path: `/api/analytics/datasets/${dataset}/query`,
});
const column = (name: string, type = "string", filterable = true) => ({
  name,
  type,
  source: { kind: "column", column: name },
  filterable,
  groupable: true,
});

/**
 * A chat-drafted release as the app publishes it: only the drafter's `plan_filter`
 * is declared. The executor rehydrates it, and Datasets lets callers filter on
 * every filterable dimension and joined field anyway (RFC 0024).
 */
const deployment = prepareProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "tenants",
      source: "hq_saas.tenants",
      tenant: { kind: "not-required" },
      dimensions: [column("tenant_id"), column("plan"), column("region")],
      measures: [{ name: "count", aggregation: "count", field: "tenant_id", filters: [] }],
      filters: [{ name: "plan_filter", field: "plan", operators: ["eq", "in"] }],
      relationships: [],
      endpoint: endpoint("tenants"),
    },
    {
      name: "events",
      source: "hq_saas.events",
      tenant: { kind: "not-required" },
      dimensions: [
        column("event_id", "string", false),
        column("tenant_id"),
        column("country"),
        column("amount", "number"),
      ],
      measures: [{ name: "count", aggregation: "count", field: "event_id", filters: [] }],
      filters: [],
      relationships: [
        {
          name: "tenant",
          kind: "belongsTo",
          target: "tenants",
          from: "tenant_id",
          to: "tenant_id",
          queryable: true,
        },
      ],
      endpoint: endpoint("events"),
    },
  ],
}).contract;

const runtime = createPortableSemanticRuntime({
  // Compiling builds SQL only; nothing connects.
  queryBuilder: createQueryBuilder({
    host: "http://clickhouse.invalid:8123",
    username: "reader",
    password: "unused",
    database: "hq_saas",
  }),
});

/** A query filter as it crosses the contract: `reference <operator> literal`. */
const where = (field: string, operator: string, value: string | number | readonly string[]) => ({
  kind: "comparison",
  operator,
  left: { kind: "reference", name: field },
  right: {
    kind: "literal",
    value: Array.isArray(value) ? { $hypequery: { type: "array", values: value } } : value,
  },
});

function compile(dataset: string, ...filters: ReturnType<typeof where>[]) {
  return runtime
    .compile({
      deployment,
      dataset: deployment.datasets.find((item) => item.name === dataset)!,
      operation: { kind: "dataset", dataset, measures: ["count"], filters } as never,
      tenant: undefined,
      budget: { maxRows: 100 },
      activationRevision: "a".repeat(64),
    })
    .describe();
}

/** The filters the planner accepted, or the reason it refused the query. */
const planned = (dataset: string, filter: ReturnType<typeof where>) => {
  try {
    return compile(dataset, filter).filters;
  } catch (error) {
    return String(error);
  }
};

describe("filters on a published chat-drafted release", () => {
  it("keeps the declared filter and filters every other filterable dimension", () => {
    for (const [dataset, filter] of [
      ["tenants", where("plan_filter", "eq", "pro")],
      ["tenants", where("plan", "in", ["pro"])],
      ["tenants", where("region", "like", "eu%")],
      ["events", where("amount", "gte", 10)],
      ["events", where("country", "eq", "DE")],
    ] as const)
      expect(planned(dataset, filter)).toEqual([
        { field: filter.left.name, operator: filter.operator },
      ]);
  });

  it("filters through a relationship on the target's filterable dimensions", () => {
    expect(planned("events", where("tenant.region", "eq", "eu"))).toEqual([
      { field: "tenant.region", operator: "eq" },
    ]);
    expect(planned("events", where("tenant.plan", "in", ["pro"]))).toEqual([
      { field: "tenant.plan", operator: "in" },
    ]);
  });

  it("still refuses dimensions marked not filterable and the declared filter's narrowed operators", () => {
    expect(planned("events", where("event_id", "eq", "x"))).toContain(
      "Unknown filter fields: event_id",
    );
    expect(planned("tenants", where("plan", "like", "p%"))).toContain(
      'Filter "plan" does not allow operator "like"',
    );
    expect(planned("events", where("tenant.plan_filter", "eq", "pro"))).toContain(
      'Unknown dimension "plan_filter" on relationship "tenant"',
    );
  });
});
