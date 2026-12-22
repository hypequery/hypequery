import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { applyChange, changeCount, changeSetOf, revertChange } from "./change-set";
import { EMPTY_CONTRACT, applyTool } from "../tools/tools";
import type { JoinCheck } from "@hypequery/onboard-engine/join-check";

const column = (name: string, type: string) => ({ name, type, comment: "", supported: true });
const schema: DiscoveredSchema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "orders",
      comment: "",
      supported: true,
      columns: [
        column("customer_id", "UInt64"),
        column("status", "String"),
        column("amount", "Decimal(18, 2)"),
        column("refund_amount", "Decimal(18, 2)"),
        column("org_id", "String"),
        column("churned_at", "Nullable(DateTime)"),
      ],
    },
    {
      name: "customers",
      comment: "",
      supported: true,
      columns: [column("customer_id", "UInt64"), column("channel", "String")],
    },
  ],
};
const copy = (name: string) => ({ label: name, description: `The ${name}.`, synonyms: [name] });
/** check_join measured the orders → customers key: unique, every key found. */
const joinChecks: JoinCheck[] = [
  {
    child: { table: "orders", column: "customer_id" },
    parent: { table: "customers", column: "customer_id" },
    status: "measured",
    reason: "",
    containment: 1,
    unique: true,
  },
];

function step(contract: ProtocolDeploymentContractAnyVersion, name: string, input: unknown) {
  const outcome = applyTool(name, input, contract, schema, {}, { joinChecks });
  expect(outcome.isError).toBe(false);
  return outcome.contract;
}

function published(): ProtocolDeploymentContractAnyVersion {
  let contract = step(EMPTY_CONTRACT, "upsert_dataset", {
    name: "orders",
    table: "orders",
    description: "Every order.",
    dimensions: [
      {
        name: "status",
        column: "status",
        label: "Status",
        description: "Status.",
        filterable: true,
        groupable: true,
      },
    ],
    measures: [{ name: "revenue", aggregation: "sum", column: "amount", ...copy("revenue") }],
    filters: [],
  });
  contract = step(contract, "upsert_dataset", {
    name: "customers",
    table: "customers",
    description: "Every customer.",
    dimensions: [],
    measures: [],
    filters: [],
  });
  return contract;
}

/** The turn in the design: refunds, net revenue, a join and a changed dimension. */
function afterTurn(before: ProtocolDeploymentContractAnyVersion) {
  let contract = step(before, "upsert_measure", {
    dataset: "orders",
    name: "refunds",
    aggregation: "sum",
    column: "refund_amount",
    ...copy("refunds"),
  });
  contract = step(contract, "upsert_measure", {
    dataset: "orders",
    name: "net_revenue",
    aggregation: "derived",
    formula: "revenue - refunds",
    ...copy("net revenue"),
  });
  contract = step(contract, "upsert_relationship", {
    dataset: "orders",
    name: "customer",
    kind: "belongsTo",
    target: "customers",
    from: "customer_id",
    to: "customer_id",
    queryable: true,
  });
  contract = step(contract, "upsert_dimension", {
    dataset: "orders",
    name: "status",
    column: "status",
    label: "Order status",
    description: "Status.",
    filterable: true,
    groupable: true,
  });
  return step(contract, "set_access", { dataset: "orders", tenant_column: "org_id" });
}

describe("changeSetOf", () => {
  it("lists each change with the definition a person reads", () => {
    const before = published();
    const set = changeSetOf(before, afterTurn(before));
    expect(set.datasets).toEqual(["orders"]);
    expect(
      set.rows.map(({ change, kind, title, detail }) => ({ change, kind, title, detail })),
    ).toEqual([
      {
        change: "modified",
        kind: "dataset",
        title: "orders",
        detail: expect.stringContaining("tenant"),
      },
      { change: "modified", kind: "dimension", title: "status", detail: "status · string" },
      { change: "added", kind: "measure", title: "refunds", detail: "sum(refund_amount)" },
      { change: "added", kind: "derived", title: "net_revenue", detail: "revenue - refunds" },
      {
        change: "added",
        kind: "relationship",
        title: "orders → customers",
        detail: "many-to-one on customer_id",
      },
    ]);
  });

  it("describes measure filters and removals from the earlier version", () => {
    const before = published();
    let after = step(before, "upsert_measure", {
      dataset: "orders",
      name: "paid",
      aggregation: "sum",
      column: "amount",
      filters: [{ field: "status", operator: "in", value: ["paid", "shipped"] }],
      ...copy("paid"),
    });
    after = step(after, "remove_measure", { dataset: "orders", name: "revenue" });
    const rows = changeSetOf(before, after).rows;
    expect(rows.map((row) => [row.change, row.detail])).toEqual([
      ["added", "sum(amount) where status in ('paid', 'shipped')"],
      ["removed", "sum(amount)"],
    ]);
    expect(changeCount(before, after)).toBe(2);
    expect(changeCount(before, before)).toBe(0);
  });

  it("reads a null check as 'is set', never as a date standing in", () => {
    const before = published();
    const after = step(before, "upsert_measure", {
      dataset: "orders",
      name: "churned",
      aggregation: "countDistinct",
      column: "org_id",
      filters: [{ field: "churned_at", operator: "isNotNull" }],
      ...copy("churned customers"),
    });
    expect(changeSetOf(before, after).rows.map((row) => row.detail)).toEqual([
      "countDistinct(org_id) where churned_at is set",
    ]);
  });
});

describe("revertChange", () => {
  it("undoes one row and keeps every other change", () => {
    const before = published();
    const after = afterTurn(before);
    const rows = changeSetOf(before, after).rows;
    const join = rows.find((row) => row.kind === "relationship")!;
    const reverted = revertChange(after, before, join);
    if (typeof reverted === "string") throw new Error(reverted);
    const left = changeSetOf(before, reverted).rows.map((row) => row.title);
    expect(left).toEqual(["orders", "status", "refunds", "net_revenue"]);
  });

  it("restores a modified item and dataset-level settings", () => {
    const before = published();
    const after = afterTurn(before);
    const rows = changeSetOf(before, after).rows;
    let current = after;
    for (const row of rows.filter((row) => row.change === "modified")) {
      const next = revertChange(current, before, row);
      if (typeof next === "string") throw new Error(next);
      current = next;
    }
    const orders = current.datasets[0]!;
    expect(orders.tenant).toEqual({ kind: "not-required" });
    expect(orders.dimensions[0]!.label).toBe("Status");
    expect(orders.measures.map((measure) => measure.name)).toEqual([
      "revenue",
      "refunds",
      "net_revenue",
    ]);
  });

  it("puts a removed item back in its place and removes an added dataset", () => {
    const before = published();
    let after = step(before, "upsert_measure", {
      dataset: "orders",
      name: "count",
      aggregation: "count",
      column: "status",
      ...copy("count"),
    });
    after = step(after, "remove_measure", { dataset: "orders", name: "revenue" });
    after = step(after, "remove_dataset", { name: "customers" });
    const rows = changeSetOf(before, after).rows;
    let current = after;
    for (const row of rows.filter((row) => row.change === "removed")) {
      const next = revertChange(current, before, row);
      if (typeof next === "string") throw new Error(next);
      current = next;
    }
    expect(current.datasets.map((dataset) => dataset.name)).toEqual(["orders", "customers"]);
    expect(current.datasets[0]!.measures.map((measure) => measure.name)).toEqual([
      "revenue",
      "count",
    ]);
    const added = changeSetOf(published(), current).rows.find((row) => row.change === "added")!;
    const reverted = revertChange(current, before, added);
    expect(typeof reverted !== "string" && changeCount(before, reverted)).toBe(0);
  });

  it("explains when the dataset is gone", () => {
    const before = published();
    const after = afterTurn(before);
    const row = changeSetOf(before, after).rows.find((item) => item.kind === "measure")!;
    const removed = step(after, "remove_dataset", { name: "orders" });
    expect(revertChange(removed, before, row)).toBe('Dataset "orders" is no longer in this draft.');
  });
});

describe("applyChange", () => {
  it("applies chosen rows of a proposal onto a working copy edited meanwhile", () => {
    const before = published();
    const proposal = afterTurn(before);
    // Someone renamed a label in the Data Model while the proposal waited.
    const current: ProtocolDeploymentContractAnyVersion = {
      ...before,
      datasets: before.datasets.map((dataset) =>
        dataset.name === "customers" ? { ...dataset, description: "Every account." } : dataset,
      ),
    } as ProtocolDeploymentContractAnyVersion;
    let next = current;
    for (const row of changeSetOf(before, proposal).rows.filter((row) => row.item !== "dataset")) {
      const applied = applyChange(next, proposal, row);
      if (typeof applied === "string") throw new Error(applied);
      next = applied;
    }
    const orders = next.datasets.find((dataset) => dataset.name === "orders")!;
    expect(orders.measures.map((measure) => measure.name)).toEqual([
      "revenue",
      "refunds",
      "net_revenue",
    ]);
    expect(orders.relationships.map((join) => join.target)).toEqual(["customers"]);
    // The dataset-level tenant change was not chosen, and the meanwhile edit stays.
    expect(orders.tenant).toEqual({ kind: "not-required" });
    expect(changeSetOf(current, next).rows.map((row) => row.title)).not.toContain("customers");
  });

  it("removes, adds whole datasets and explains a missing item", () => {
    const before = published();
    let proposal = step(before, "remove_measure", { dataset: "orders", name: "revenue" });
    proposal = step(proposal, "remove_dataset", { name: "customers" });
    let next = before;
    for (const row of changeSetOf(before, proposal).rows) {
      const applied = applyChange(next, proposal, row);
      if (typeof applied === "string") throw new Error(applied);
      next = applied;
    }
    expect(changeCount(proposal, next)).toBe(0);
    const added = changeSetOf(proposal, before).rows.find((row) => row.item === "measure")!;
    expect(applyChange(before, proposal, added)).toBe('"revenue" is not in the proposal.');
  });
});
