import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { provingQuery } from "./prove-query";

function dataset(name: string, scoped: boolean) {
  return {
    name,
    source: `db.${name}`,
    tenant: scoped ? { kind: "required", field: "tenant_id" } : { kind: "not-required" },
    dimensions: [
      { name: "status", type: "string", source: { kind: "column", column: "status" } },
      { name: "country", type: "string", source: { kind: "column", column: "country" } },
    ],
    measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
    filters: [],
    relationships: [],
    endpoint: {
      access: { kind: "public" },
      tenant: { kind: "not-required" },
      path: `/api/analytics/datasets/${name}/query`,
    },
  };
}
const contract = (...datasets: unknown[]) =>
  ({ kind: "hypequery-deployment", version: 2, datasets }) as unknown as ProtocolDeploymentContract;

describe("the query Prove it runs", () => {
  it("groups the first scoped dataset by a dimension and a measure", () => {
    expect(provingQuery(contract(dataset("events", false), dataset("orders", true)), "*")).toEqual({
      ok: true,
      query: {
        dataset: "orders",
        path: "/api/analytics/datasets/orders/query",
        tenantColumn: "tenant_id",
        body: { dimensions: ["status"], measures: ["revenue"], limit: 100 },
      },
    });
  });

  it("uses only fields and datasets the permission set shows", () => {
    const result = provingQuery(contract(dataset("orders", true), dataset("invoices", true)), {
      invoices: { dimensions: ["country"], measures: [] },
    });
    expect(result).toMatchObject({
      ok: true,
      query: { dataset: "invoices", body: { dimensions: ["country"], limit: 100 } },
    });
    expect(result.ok && result.query.body.measures).toBeFalsy();
  });

  it("says when nothing is scoped, or the set covers no scoped dataset", () => {
    expect(provingQuery(contract(dataset("events", false)), "*")).toEqual({
      ok: false,
      reason: "no-scoped-dataset",
    });
    expect(
      provingQuery(contract(dataset("orders", true)), {
        events: { dimensions: "*", measures: "*" },
      }),
    ).toEqual({
      ok: false,
      reason: "not-covered",
      dataset: "orders",
    });
  });
});
