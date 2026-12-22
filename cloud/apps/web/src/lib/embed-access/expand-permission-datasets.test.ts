import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import { expandPermissionDatasets } from "./expand-permission-datasets";

const deployment = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    { name: "orders", endpoint: { path: "/q" } },
    // A relationship target with no endpoint of its own; joins reach it.
    { name: "customers" },
    { name: "invoices", endpoint: { path: "/q" } },
  ],
} as unknown as ProtocolDeploymentContract;

describe("permission set datasets", () => {
  it("keeps listed datasets as they are", () => {
    const listed = { orders: { dimensions: ["status"], measures: "*" } } as const;
    expect(expandPermissionDatasets(listed, deployment)).toBe(listed);
  });

  it("reads * as every dataset the live release publishes, with every field", () => {
    expect(expandPermissionDatasets("*", deployment)).toEqual({
      orders: { dimensions: "*", measures: "*" },
      customers: { dimensions: "*", measures: "*" },
      invoices: { dimensions: "*", measures: "*" },
    });
    expect(expandPermissionDatasets("*", undefined)).toEqual({});
  });
});
