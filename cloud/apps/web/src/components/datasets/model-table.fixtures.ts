import type { ProtocolDeploymentDataset } from "@hypequery/protocol";

/** A dataset that uses every contract 2 feature the Data Model table shows. */
const reference = (name: string) => ({ kind: "reference", name });
const literal = (value: unknown) => ({ kind: "literal", value });
const sql = (text: string, kind: string, dependencies: string[]) => ({
  kind: "sql-expression",
  dialect: "clickhouse",
  sql: text,
  output: { kind },
  dependencies,
});

export const orders = {
  name: "orders",
  description: "Every paid order.",
  source: "orders",
  tenant: { kind: "required", field: "orgId" },
  timeField: "createdAt",
  owner: "finance",
  defaults: { dimensions: ["status"], timeGrain: "month" },
  limits: { maxDimensions: 4, maxMeasures: 8, maxFilters: 6, maxResultSize: 10000 },
  freshness: { maxAgeSeconds: 3600 },
  endpoint: {
    access: { kind: "authenticated", roles: ["analyst"], scopes: ["read:orders"] },
    tenant: { kind: "required", mode: "auto-inject", column: "org_id" },
    path: "/api/analytics/datasets/orders/query",
    maxLimit: 5000,
    cacheTtlMs: 60000,
  },
  dimensions: [
    {
      name: "status",
      type: "string",
      source: { kind: "column", column: "status" },
      filterable: true,
      groupable: true,
      label: "Status",
      description: "Where the order is.",
    },
    {
      name: "createdAt",
      type: "timestamp",
      source: { kind: "column", column: "created_at" },
      filterable: true,
      groupable: false,
    },
    {
      name: "region",
      type: "string",
      source: sql("lower(region)", "string", ["region"]),
      filterable: false,
      groupable: true,
    },
  ],
  measures: [
    {
      name: "revenue",
      aggregation: "sum",
      field: "amount",
      filters: [],
      label: "Revenue",
      format: "currency",
      currency: "USD",
      description: "Total paid order value.",
    },
    {
      name: "paidOrders",
      aggregation: "countDistinct",
      field: "id",
      filters: [
        { kind: "comparison", operator: "eq", left: reference("status"), right: literal("paid") },
      ],
    },
    { name: "p95", aggregation: "percentile", field: "amount", level: 0.95, filters: [] },
    {
      name: "netRevenue",
      aggregation: "sum",
      field: "amount",
      sql: sql("amount - refunded_amount", "number", ["amount", "refunded_amount"]),
      filters: [],
    },
    {
      name: "lastStatus",
      aggregation: "argMax",
      field: "status",
      argField: "createdAt",
      filters: [],
    },
    {
      kind: "derived",
      name: "averageOrder",
      uses: [
        { alias: "total", measure: "revenue" },
        { alias: "count", measure: "paidOrders" },
      ],
      expression: {
        kind: "binary",
        operator: "divide",
        left: reference("total"),
        right: { kind: "call", function: "nullIfZero", args: [reference("count")] },
      },
      format: "currency",
    },
  ],
  filters: [{ name: "status", field: "status", operators: ["eq", "in", "neq"], label: "Status" }],
  relationships: [
    {
      name: "customer",
      kind: "belongsTo",
      target: "customers",
      from: "customerId",
      to: "id",
      queryable: true,
    },
    {
      name: "items",
      kind: "hasMany",
      target: "lineItems",
      from: "id",
      to: "orderId",
      queryable: false,
    },
    {
      name: "invoice",
      kind: "hasOne",
      target: "invoices",
      from: "id",
      to: "orderId",
      queryable: true,
    },
  ],
} as unknown as ProtocolDeploymentDataset;

/** Minimal datasets the relationships of `orders` point at, so the fixture is a valid contract. */
const target = (name: string, key: string) => ({
  name,
  source: name,
  tenant: { kind: "not-required" },
  dimensions: [
    {
      name: key,
      type: "string",
      source: { kind: "column", column: key },
      filterable: true,
      groupable: true,
    },
  ],
  measures: [],
  filters: [],
  relationships: [],
});

export const ordersContract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    orders,
    target("customers", "id"),
    target("lineItems", "orderId"),
    target("invoices", "orderId"),
  ],
};
