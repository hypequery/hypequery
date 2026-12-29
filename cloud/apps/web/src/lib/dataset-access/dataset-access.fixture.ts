import { validateProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { AnyContract } from "@/lib/contracts";

/**
 * A model with a dataset to limit (`payroll`), one that joins into it
 * (`orders`, by `pay`), and one with nothing to do with either (`visits`).
 */

const column = (name: string) => ({
  name,
  type: "string",
  source: { kind: "column", column: name },
  filterable: true,
  groupable: true,
});

export const publicDataset = (
  name: string,
  source: string,
  more: Record<string, unknown> = {},
) => ({
  name,
  source,
  tenant: { kind: "not-required" },
  dimensions: [column("id"), column("region")],
  measures: [{ name: "total", aggregation: "sum", field: "amount", filters: [] }],
  filters: [],
  relationships: [],
  endpoint: {
    access: { kind: "public" },
    tenant: { kind: "not-required" },
    path: `/api/analytics/datasets/${name}/query`,
  },
  ...more,
});

export const PAYROLL = publicDataset("payroll", "hr.payroll");
export const ORDERS = publicDataset("orders", "sales.orders", {
  relationships: [
    { name: "pay", kind: "belongsTo", target: "payroll", from: "id", to: "id", queryable: true },
  ],
});
export const VISITS = publicDataset("visits", "web.visits");

export const release = (...datasets: readonly object[]): AnyContract =>
  validateProtocolDeploymentContractAnyVersion({
    kind: "hypequery-deployment",
    version: 2,
    datasets,
  });
