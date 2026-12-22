import { validateProtocolDeploymentContract } from "@hypequery/protocol";
export const contract = validateProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      endpoint: {
        path: "/api/orders",
        access: { kind: "authenticated", roles: [], scopes: [] },
        tenant: { kind: "not-required" },
      },
      dimensions: [
        {
          name: "created_at",
          source: { kind: "column", column: "created_at" },
          type: "timestamp",
          filterable: true,
          groupable: true,
        },
        {
          name: "ingested_at",
          source: { kind: "column", column: "ingested_at" },
          type: "timestamp",
          filterable: true,
          groupable: true,
        },
        {
          name: "status",
          source: { kind: "column", column: "status" },
          type: "string",
          filterable: true,
          groupable: true,
        },
      ],
      measures: [
        { name: "revenue", aggregation: "sum", field: "amount", filters: [] },
        { name: "net", aggregation: "sum", field: "net_amount", filters: [] },
      ],
      filters: [
        { name: "created_period", field: "created_at", operators: ["gte", "lt"] },
        { name: "ingest_period", field: "ingested_at", operators: ["gte", "lt"] },
        { name: "status_choice", field: "status", operators: ["eq"] },
      ],
      relationships: [],
    },
  ],
});
export const anchor = {
  metric: "Revenue",
  value: "100",
  period: "October 2026",
  source: "Board dashboard",
};
export const binding = {
  dataset: "orders",
  measure: "revenue",
  timeField: "created_at",
  sourceTable: "orders",
  from: "2026-10-01T00:00:00Z",
  to: "2026-11-01T00:00:00Z",
  tolerancePct: 1,
  alternatives: [
    { kind: "filter" as const, field: "status_choice", value: "paid" },
    { kind: "measure" as const, measure: "net" },
    { kind: "time" as const, timeField: "ingested_at" },
  ],
};
