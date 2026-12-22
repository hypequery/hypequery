import { describe, expect, it } from "vitest";
import { validateProtocolDeploymentContract } from "@hypequery/protocol";
import { runColumnSemantics } from "@hypequery/onboard-engine/column-semantics";
import {
  semanticsSchema,
  semanticGroups,
} from "@hypequery/onboard-engine/testing/column-semantics-fixture";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { currencyColumn, currencyValues } from "@hypequery/onboard-engine/currency-columns";
import { columnSemanticsEntries } from "@/lib/semantic-draft/ledger/column-semantics-ledger";

const contract = (tenant: object) =>
  validateProtocolDeploymentContract({
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "sales",
        source: "sales",
        description: "Sales",
        tenant,
        dimensions: [
          {
            name: "tenant_id",
            type: "string",
            source: { kind: "column", column: "tenant_id" },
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
const schema: DiscoveredSchema = {
  ...semanticsSchema,
  tables: [
    {
      ...semanticsSchema.tables[0]!,
      columns: [
        { name: "amount", type: "Decimal(20,2)", supported: true, comment: "" },
        { name: "tenant_id", type: "String", supported: true, comment: "" },
        { name: "ccy", type: "LowCardinality(String)", supported: true, comment: "" },
      ],
    },
  ],
};
const currencies = semanticGroups([
  ["EUR", "2", "30"],
  ["USD", "1", "10"],
]);

describe("currency columns", () => {
  it("knows currency codes by value, not just three capitals", () => {
    const rows = (...values: string[]) => values.map((value) => ({ value, rows: 1 }));
    expect(currencyValues(rows("EUR", "USD", "GBP"))).toBe(true);
    expect(currencyValues(rows("USA", "GBR"))).toBe(false);
    expect(currencyValues([])).toBe(false);
    const string = { name: "ccy", type: "String", comment: "", supported: true };
    expect(currencyColumn(string, rows("EUR"))).toBe(true);
    expect(currencyColumn({ ...string, name: "currency" })).toBe(true);
    expect(currencyColumn({ ...string, type: "Float64" }, rows("EUR"))).toBe(false);
  });

  it("checks a measure's unit against a column whose values are currencies", async () => {
    const report = await runColumnSemantics(
      schema,
      contract({ kind: "not-required" }),
      ["sales"],
      async () => currencies,
      () => 0,
    );
    const unit = report.observations.filter((item) => item.check === "M3");
    expect(unit.map((item) => item.column)).toEqual(["ccy"]);
    expect(unit[0]).toMatchObject({ status: "observed", sampledDistinct: 2 });
    expect(report.observations.some((item) => item.check === "T1")).toBe(false);
  });

  it("counts currencies per tenant in a bounded sample, keeping tenant values out", async () => {
    const queries: string[] = [];
    const run = (maxDistinct: string) =>
      runColumnSemantics(
        schema,
        contract({ kind: "required", field: "tenant_id" }),
        ["sales"],
        async (sql) => {
          queries.push(sql);
          return sql.includes("max_distinct")
            ? JSON.stringify({ sampled_rows: "3", tenants: "2", max_distinct: maxDistinct })
            : currencies;
        },
        () => 0,
      );
    const single = await run("1");
    const check = single.observations.find((item) => item.check === "T1")!;
    expect(check).toMatchObject({
      id: "T1:sales:ccy:tenant_id:",
      status: "observed",
      perTenant: { column: "tenant_id", tenants: 2, maxDistinct: 1 },
    });
    expect(check.proof?.sql).toContain("LIMIT 10000");
    expect(check.proof?.sql).toContain("_partition_id = '202610'");
    expect(JSON.stringify(check.proof?.result)).not.toContain("tenant_id");
    // The tenant dataset's own unit check still waits for a tenant-scoped check.
    expect(single.observations.find((item) => item.check === "M3")?.status).toBe("skipped");
    const ledger = columnSemanticsEntries(
      { ...schema, columnSemantics: single },
      contract({ kind: "required", field: "tenant_id" }),
    );
    expect(ledger.find((entry) => entry.logicalKey === `semantics:${check.id}`)?.claim).toBe(
      "Each sampled tenant uses a single ccy value.",
    );
    const mixed = await run("3");
    expect(mixed.observations.find((item) => item.check === "T1")?.status).toBe("finding");
  });
});
