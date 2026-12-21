import { describe, expect, it, vi } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema } from "./introspection";
import { runMeasureChecks, type VerificationQuery } from "./measure-checks";

const column = (name: string, type = "String") => ({ name, type, supported: true, comment: "" });

const schema: DiscoveredSchema = {
  database: "test",
  truncated: false,
  tables: [
    {
      name: "orders",
      supported: true,
      comment: "",
      engine: "MergeTree",
      partitionKey: "period",
      columns: [column("amount", "Decimal(20,2)"), column("customer_id"), column("region")],
    },
    {
      name: "customers",
      supported: true,
      comment: "",
      engine: "MergeTree",
      columns: [column("id"), column("region")],
    },
  ],
};

// A customer ID is unique only together with its region.
const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      dimensions: [],
      filters: [],
      measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
      relationships: [
        {
          name: "customer",
          kind: "belongsTo",
          target: "customers",
          from: "customer_id",
          to: "id",
          keys: [
            { from: "customer_id", to: "id" },
            { from: "region", to: "region" },
          ],
          queryable: true,
        },
      ],
    },
    {
      name: "customers",
      source: "customers",
      tenant: { kind: "not-required" },
      dimensions: [],
      filters: [],
      measures: [],
      relationships: [],
    },
  ],
} as unknown as ProtocolDeploymentContract;

const row = JSON.stringify({
  primary_value: "30.00",
  secondary_value: "30.00",
  primary_rows: "3",
  secondary_rows: "3",
  populated: "3",
  parts: 2,
});

describe("J1 on a composite relationship key", () => {
  it("joins and narrows the parent on every key pair, as the executor does", async () => {
    const query = vi.fn<VerificationQuery>(async () => row);
    const checks = await runMeasureChecks(schema, contract, query, () => 0);
    expect(checks.find((check) => check.check === "J1")?.outcome).toBe("passed");
    const join = query.mock.calls.map(([sql]) => sql).find((sql) => sql.includes("LEFT JOIN"));
    expect(join).toContain("ON b.`customer_id` = t.`id` AND b.`region` = t.`region`");
  });

  it("narrows a sampled check's parent rows on the whole key", async () => {
    const sampled: DiscoveredSchema = {
      ...schema,
      tables: schema.tables.map((table) =>
        table.name === "orders"
          ? {
              ...table,
              engine: "ReplacingMergeTree",
              engineMetadata: { family: "ReplacingMergeTree", versionColumn: "version" },
              sortingKey: "customer_id",
              columns: [...table.columns, column("version", "UInt64")],
            }
          : table,
      ),
    };
    const query = vi.fn<VerificationQuery>(async () => row);
    await runMeasureChecks(sampled, contract, query, () => 0);
    const join = query.mock.calls.map(([sql]) => sql).find((sql) => sql.includes("LEFT JOIN"));
    expect(join).toContain("WHERE (`id`, `region`) IN (SELECT `customer_id`, `region` FROM");
    expect(join).toContain("ON b.`customer_id` = t.`id` AND b.`region` = t.`region`");
  });
});
