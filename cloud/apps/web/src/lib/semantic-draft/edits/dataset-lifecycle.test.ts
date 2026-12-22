import { describe, expect, it } from "vitest";
import type { DraftContract } from "@/lib/contracts";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { addDataset, removeDataset, suggestDatasetName } from "./dataset-lifecycle";

const column = (name: string, type: string) => ({ name, type, supported: true });
const schema = {
  tables: [
    {
      name: "orders",
      supported: true,
      columns: [
        column("order_id", "String"),
        column("amount", "Float64"),
        column("created_at", "DateTime"),
      ],
    },
    { name: "weird", supported: false, columns: [] },
  ],
} as unknown as DiscoveredSchema;
const empty = { datasets: [] } as unknown as DraftContract;

describe("addDataset", () => {
  it("starts a dataset from the table's columns with the default access", () => {
    const next = addDataset(empty, schema, "orders", "orders");
    expect(typeof next).not.toBe("string");
    const dataset = (next as DraftContract).datasets[0]!;
    expect(dataset.source).toBe("orders");
    expect(dataset.measures.map((m) => m.name)).toEqual(
      expect.arrayContaining(["row_count", "sum_amount"]),
    );
    expect(dataset.dimensions.map((d) => d.name)).toContain("created_at");
    expect(dataset.timeField).toBe("created_at");
    expect(dataset.endpoint?.access).toEqual({ kind: "authenticated", roles: [], scopes: [] });
    expect(dataset.tenant).toEqual({ kind: "not-required" });
    // Drafts are edited in the contract 3 shape: the allow-list is `allowedFilters`.
    expect(dataset).not.toHaveProperty("filters");
    expect(Array.isArray(dataset.allowedFilters)).toBe(true);
  });

  it("refuses duplicates, bad names and unsupported tables", () => {
    const once = addDataset(empty, schema, "orders", "orders") as DraftContract;
    expect(addDataset(once, schema, "orders", "orders")).toMatch(/already exists/);
    expect(addDataset(empty, schema, "orders", "1 bad")).toMatch(/letters/);
    expect(addDataset(empty, schema, "weird", "weird")).toMatch(/not a table/);
  });
});

describe("removeDataset", () => {
  it("removes a dataset nothing joins to, and refuses one that is joined", () => {
    const once = addDataset(empty, schema, "orders", "orders") as DraftContract;
    expect((removeDataset(once, "orders") as DraftContract).datasets).toEqual([]);
    const joined = {
      datasets: [
        once.datasets[0],
        { ...once.datasets[0], name: "lines", relationships: [{ target: "orders" }] },
      ],
    } as unknown as DraftContract;
    expect(removeDataset(joined, "orders")).toMatch(/join/);
  });
});

describe("suggestDatasetName", () => {
  it("numbers a name another dataset has", () => {
    expect(suggestDatasetName("db.orders", [])).toBe("orders");
    expect(suggestDatasetName("orders", ["orders"])).toBe("orders_2");
  });
});
