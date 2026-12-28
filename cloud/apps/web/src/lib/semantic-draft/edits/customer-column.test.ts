import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { contractCustomerScope } from "@/lib/customer-access/contract-customer-scope";
import type { DraftContract } from "@/lib/contracts";
import { customerColumnOptions, setCustomerColumn } from "./customer-column";
import { addDataset } from "./dataset-lifecycle";

const column = (name: string, type: string, supported = true) => ({ name, type, supported });
const schema = {
  tables: [
    {
      name: "orders",
      supported: true,
      columns: [
        column("order_id", "String"),
        column("created_at", "DateTime"),
        column("tenant_id", "UInt32"),
        column("blob", "AggregateFunction(sum, UInt64)", false),
      ],
    },
  ],
} as unknown as DiscoveredSchema;
const draft = addDataset(
  { datasets: [] } as unknown as DraftContract,
  schema,
  "orders",
  "orders",
) as DraftContract;

describe("customerColumnOptions", () => {
  it("offers text and number columns, those named like a customer first", () => {
    expect(customerColumnOptions(schema, "orders")).toEqual(["tenant_id", "order_id"]);
    expect(customerColumnOptions(schema, "gone")).toEqual([]);
    expect(customerColumnOptions(schema, null)).toEqual([]);
  });
});

describe("setCustomerColumn", () => {
  it("scopes the dataset and its endpoint, and settles the warning", () => {
    expect(contractCustomerScope(draft, null)[0]).toMatchObject({ candidate: "tenant_id" });
    const next = setCustomerColumn(draft, schema, "orders", "tenant_id") as DraftContract;
    expect(next.datasets[0]!.tenant).toEqual({ kind: "required", field: "tenant_id" });
    expect(next.datasets[0]!.endpoint?.tenant).toEqual({
      kind: "required",
      mode: "auto-inject",
      column: "tenant_id",
    });
    expect(contractCustomerScope(next, null)[0]).toMatchObject({
      scoped: true,
      scopedBy: "tenant_id",
      candidate: null,
    });
    // Only who sees the rows changes.
    expect(next.datasets[0]!.measures).toEqual(draft.datasets[0]!.measures);
  });

  it("shares it with every customer again", () => {
    const scoped = setCustomerColumn(draft, schema, "orders", "tenant_id") as DraftContract;
    const shared = setCustomerColumn(scoped, schema, "orders", null) as DraftContract;
    expect(shared.datasets[0]!.tenant).toEqual({ kind: "not-required" });
    expect(shared.datasets[0]!.endpoint?.tenant).toEqual({ kind: "not-required" });
  });

  it("says why it can't", () => {
    expect(setCustomerColumn(draft, schema, "gone", "tenant_id")).toMatch(/no dataset/);
    expect(setCustomerColumn(draft, schema, "orders", "nope")).toMatch(/not a supported column/);
  });
});
