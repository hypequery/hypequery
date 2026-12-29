import { validateProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import type { AnyContract } from "@/lib/contracts";
import { ORDERS, PAYROLL, publicDataset, release, VISITS } from "./dataset-access.fixture";
import { openDatasetVisibility, withoutDatasets } from "./narrow";

const closed = new Set(["payroll"]);

describe("a release without its closed datasets", () => {
  it("leaves out the dataset and every join into it, and is still a valid contract", () => {
    const whole = release(PAYROLL, ORDERS, VISITS);
    const open = withoutDatasets(whole, closed);
    expect(open.datasets.map((dataset) => String(dataset.name))).toEqual(["orders", "visits"]);
    expect(JSON.stringify(open)).not.toMatch(/pay/);
    expect(() => validateProtocolDeploymentContractAnyVersion(open)).not.toThrow();
    // The one the gateway runs from is untouched.
    expect(whole.datasets).toHaveLength(3);
  });

  it("drops a filter, and what is measured over it, that reads through the join", () => {
    const orders = {
      ...ORDERS,
      filters: [
        { name: "grade", field: "pay.region", type: "string", operators: ["eq"] },
        { name: "region", field: "region", type: "string", operators: ["eq"] },
      ],
      measures: [
        ...ORDERS.measures,
        { name: "senior", aggregation: "sum", field: "amount", filters: [{ field: "grade" }] },
        { name: "ratio", derived: { inputs: ["senior", "total"] } },
      ],
    };
    const [dataset] = withoutDatasets({ datasets: [orders] } as unknown as AnyContract, closed)
      .datasets as unknown as {
      filters: { name: string }[];
      measures: { name: string }[];
    }[];
    expect(dataset!.filters.map((filter) => filter.name)).toEqual(["region"]);
    expect(dataset!.measures.map((measure) => measure.name)).toEqual(["total"]);
    expect(openDatasetVisibility({ datasets: [orders] } as never, closed).datasets).toEqual({
      orders: { dimensions: "*", measures: ["total"] },
    });
  });

  it("tells the data plane about open datasets only", () => {
    expect(openDatasetVisibility(release(PAYROLL, ORDERS, VISITS), closed)).toEqual({
      kind: "hypequery-field-visibility",
      version: 1,
      datasets: {
        orders: { dimensions: "*", measures: "*" },
        visits: { dimensions: "*", measures: "*" },
      },
    });
  });

  it("is the same release when nothing is closed", () => {
    const whole = release(publicDataset("a", "a"));
    expect(withoutDatasets(whole, new Set())).toBe(whole);
  });
});
