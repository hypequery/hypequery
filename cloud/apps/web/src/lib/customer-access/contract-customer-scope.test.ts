import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import { contractCustomerScope, unsettledCustomerScope } from "./contract-customer-scope";

const dimension = (name: string, column = name) => ({
  name,
  type: "string",
  source: { kind: "column", column },
  filterable: true,
  groupable: true,
});
const endpoint = (tenant: unknown = { kind: "not-required" }) => ({
  access: { kind: "authenticated", roles: [], scopes: [] },
  tenant,
  path: "/q",
});
const link = (name: string, kind: string, target: string, from: string) => ({
  name,
  kind,
  target,
  from,
  to: `${target}.id`,
  queryable: true,
});
const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: (
    [
      {
        name: "invoices",
        tenant: { kind: "required", field: "tenant_id" },
        dimensions: [dimension("tenant_id")],
        endpoint: endpoint({ kind: "required", mode: "auto-inject", column: "tenant_id" }),
      },
      {
        name: "events",
        tenant: { kind: "not-required" },
        dimensions: [dimension("org", "org_id")],
        endpoint: endpoint({ kind: "required", mode: "auto-inject", column: "org_id" }),
      },
      {
        name: "orders",
        tenant: { kind: "not-required" },
        dimensions: [dimension("customer", "Tenant_ID")],
        endpoint: endpoint(),
      },
      {
        name: "regions",
        tenant: { kind: "not-required" },
        dimensions: [dimension("code")],
        endpoint: endpoint(),
      },
      // A relationship target with no endpoint of its own isn't reviewed.
      { name: "customers", tenant: { kind: "not-required" }, dimensions: [dimension("tenant_id")] },
      {
        name: "seats",
        tenant: { kind: "not-required" },
        dimensions: [dimension("plan")],
        measures: [
          { name: "workspaces", aggregation: "countDistinct", field: "seats.workspace_id" },
        ],
        endpoint: endpoint(),
      },
      {
        name: "usage",
        tenant: { kind: "not-required" },
        dimensions: [dimension("day")],
        filters: [{ name: "company", field: "usage.company_id", operators: ["eq"] }],
        endpoint: endpoint(),
      },
      {
        name: "audit",
        tenant: { kind: "not-required" },
        dimensions: [dimension("account_id")],
        endpoint: endpoint({ kind: "required", mode: "manual" }),
      },
      // No customer column, but its rows belong to a scoped dataset's.
      {
        name: "line_items",
        tenant: { kind: "not-required" },
        dimensions: [dimension("sku")],
        relationships: [link("invoice", "belongsTo", "invoices", "invoice_id")],
        endpoint: endpoint(),
      },
      // Two links away: notes → line_items → invoices.
      {
        name: "notes",
        tenant: { kind: "not-required" },
        dimensions: [dimension("text")],
        relationships: [link("line_item", "belongsTo", "line_items", "line_item_id")],
        endpoint: endpoint(),
      },
      // Linked only to shared data, or only by hasMany: not a customer's rows.
      {
        name: "countries",
        tenant: { kind: "not-required" },
        dimensions: [dimension("iso")],
        relationships: [
          link("region", "belongsTo", "regions", "region_code"),
          link("invoices", "hasMany", "invoices", "iso"),
        ],
        endpoint: endpoint(),
      },
    ] as Record<string, unknown>[]
  ).map((dataset) => ({ measures: [], filters: [], relationships: [], ...dataset })),
} as unknown as ProtocolDeploymentContract;

describe("customer scope of a code-deployed contract", () => {
  it("names each published dataset's scope and flags unscoped customer columns", () => {
    const none = { via: null, shared: false };
    expect(contractCustomerScope(contract, null, null)).toEqual([
      { dataset: "invoices", scoped: true, scopedBy: "tenant_id", candidate: null, ...none },
      { dataset: "events", scoped: true, scopedBy: "org_id", candidate: null, ...none },
      { dataset: "orders", scoped: false, scopedBy: null, candidate: "Tenant_ID", ...none },
      { dataset: "regions", scoped: false, scopedBy: null, candidate: null, ...none },
      // Measure and filter fields expose a customer column too.
      { dataset: "seats", scoped: false, scopedBy: null, candidate: "workspace_id", ...none },
      { dataset: "usage", scoped: false, scopedBy: null, candidate: "company_id", ...none },
      // Scoped by a manual endpoint policy that names no column.
      { dataset: "audit", scoped: true, scopedBy: null, candidate: null, ...none },
      // Linked to a scoped dataset: flagged by the key that links it.
      {
        dataset: "line_items",
        scoped: false,
        scopedBy: null,
        candidate: "invoice_id",
        via: { dataset: "invoices", customerColumn: "tenant_id" },
        shared: false,
      },
      {
        dataset: "notes",
        scoped: false,
        scopedBy: null,
        candidate: "line_item_id",
        via: { dataset: "line_items", customerColumn: null },
        shared: false,
      },
      { dataset: "countries", scoped: false, scopedBy: null, candidate: null, ...none },
    ]);
    expect(unsettledCustomerScope(contractCustomerScope(contract, null, null))).toHaveLength(5);
  });

  it("settles a flagged dataset only for the column it was confirmed for", () => {
    const by = { by: "user-1", at: "2026-10-30T00:00:00.000Z" };
    expect(
      unsettledCustomerScope(
        contractCustomerScope(contract, { orders: { column: "Tenant_ID", ...by } }, null),
      ).map((scope) => scope.dataset),
    ).toEqual(["seats", "usage", "line_items", "notes"]);
    // A later release that exposes a different customer column asks again.
    expect(
      unsettledCustomerScope(
        contractCustomerScope(contract, { orders: { column: "account_id", ...by } }, null),
      ),
    ).toHaveLength(5);
    // A linked dataset is settled by confirming it for the key that links it.
    expect(
      contractCustomerScope(contract, { line_items: { column: "invoice_id", ...by } }, null).find(
        (scope) => scope.dataset === "line_items",
      )?.shared,
    ).toBe(true);
  });
});

describe("a customer column the dataset doesn't expose", () => {
  const hidden = {
    ...contract,
    datasets: [
      {
        name: "visits",
        source: "events",
        tenant: { kind: "not-required" },
        dimensions: [dimension("device")],
        measures: [],
        filters: [],
        endpoint: endpoint(),
      },
    ],
  } as unknown as ProtocolDeploymentContract;
  const tables = {
    tables: [
      { name: "users", columns: [{ name: "account_id" }] },
      { name: "events", columns: [{ name: "device" }, { name: "Tenant_ID" }] },
    ],
  };

  it("is found in the dataset's own table", () => {
    expect(contractCustomerScope(hidden, null, tables)).toMatchObject([
      { dataset: "visits", scoped: false, candidate: "Tenant_ID", via: null, shared: false },
    ]);
  });

  it("can be confirmed as shared", () => {
    const shared = { visits: { column: "Tenant_ID", by: "user", at: "2026-01-01" } };
    expect(unsettledCustomerScope(contractCustomerScope(hidden, shared, tables))).toEqual([]);
  });

  it("isn't reported without a scan of the tables, or for another table's column", () => {
    expect(contractCustomerScope(hidden, null, null)[0]!.candidate).toBeNull();
    expect(
      contractCustomerScope(hidden, null, { tables: tables.tables.slice(0, 1) })[0]!.candidate,
    ).toBeNull();
  });

  it("yields to a column the dataset exposes, which earlier confirmations name", () => {
    const exposed = {
      ...hidden,
      datasets: [{ ...hidden.datasets[0]!, dimensions: [dimension("account_id")] }],
    } as unknown as ProtocolDeploymentContract;
    expect(contractCustomerScope(exposed, null, tables)[0]!.candidate).toBe("account_id");
  });
});
