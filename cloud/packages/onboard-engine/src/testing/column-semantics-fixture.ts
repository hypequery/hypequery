import { validateProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema } from "../introspection";
export const semanticsContract = validateProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "sales",
      source: "sales",
      description: "Sales",
      tenant: { kind: "not-required" },
      dimensions: [
        {
          name: "currency",
          type: "string",
          source: { kind: "column", column: "currency" },
          filterable: true,
          groupable: true,
        },
      ],
      measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
      filters: [],
      relationships: [],
    },
  ],
});
export const semanticsSchema: DiscoveredSchema = {
  database: "default",
  truncated: false,
  tables: [
    {
      name: "sales",
      supported: true,
      comment: "",
      engine: "MergeTree",
      sortingKey: "id",
      partitionKey: "period",
      recentPartitionId: "202610",
      columns: [
        { name: "amount", type: "Decimal(20,2)", supported: true, comment: "" },
        { name: "currency", type: "LowCardinality(String)", supported: true, comment: "" },
        { name: "status", type: "LowCardinality(String)", supported: true, comment: "" },
        { name: "customer_email", type: "LowCardinality(String)", supported: true, comment: "" },
      ],
    },
  ],
};
export const semanticGroups = (
  values: [string | null, string, string][] = [
    ["paid", "2", "30"],
    ["PAID ", "1", "10"],
  ],
) =>
  JSON.stringify({
    sampled_rows: "3",
    sampled_distinct: String(values.length),
    groups: values.map((tuple) => [...tuple, tuple[1]]),
  });
