import { dataset, dimension, measure, publishToCloud } from "@hypequery/datasets";
import { decodeProtocolClientContract } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import { createCloudGatewayRegistry } from "@/lib/endpoints/gateway-contract";
import { FORWARDED_QUERY_FIELDS } from "@/lib/gateway/request-fields";
import {
  CONTRACT_V2_FIXTURE,
  CONTRACT_V3_FIXTURE,
} from "@/lib/datasets/contract-versions.fixtures";
import {
  CLOUD_CLIENT_CONTRACT_PROFILE,
  clientContractView,
  cloudClientContract,
} from "./live-client-contract";
import { liveSchemaHashes } from "./live-schema-hashes";

const Orders = dataset("orders", {
  source: "orders",
  tenantKey: "tenant_id",
  timeKey: "created_at",
  dimensions: {
    tenantId: dimension.string({ column: "tenant_id" }),
    createdAt: dimension.timestamp({ column: "created_at" }),
    country: dimension.string(),
    amount: dimension.number(),
  },
  measures: { revenue: measure.sum("amount"), orders: measure.count("amount") },
});
const published = publishToCloud({
  access: { roles: [], scopes: [] },
  datasets: { orders: Orders },
});
// Orders uses nothing contract 3 adds, so Core publishes contract 2: what the gateway registry reads.
if (published.version !== 2) throw new Error("Expected a contract 2 deployment.");
const deployment = published;
const target = { project: "acme", environment: "production" } as const;

describe("the live client contract the app serves", () => {
  it("round-trips as generate:client verifies it, at the paths the gateway serves", () => {
    const prepared = cloudClientContract(deployment);
    const decoded = decodeProtocolClientContract(prepared.canonical);
    expect(decoded.contentHash).toBe(prepared.contentHash);
    const registry = createCloudGatewayRegistry({ target, deployment, executionAvailable: true });
    expect(decoded.endpoints.map((endpoint) => endpoint.path)).toEqual(
      registry.endpoints.map((endpoint) => endpoint.path),
    );
  });

  it("offers having and a request timezone, which the gateway forwards", () => {
    const [orders] = cloudClientContract(deployment).contract.endpoints;
    expect(Object.values(orders!.measures).every((item) => item.having === true)).toBe(true);
    expect(orders!.time).toMatchObject({ timezone: true, defaultTimezone: "UTC" });
    for (const field of ["having", "timezone"] as const)
      expect(FORWARDED_QUERY_FIELDS).toContain(field);
  });

  it("advertises the data plane's own limits, and never the tenant column as a filter", () => {
    const [orders] = cloudClientContract(deployment).contract.endpoints;
    const endpointMax = deployment.datasets[0]!.endpoint?.maxLimit;
    expect(orders!.limits).toMatchObject({
      // The dataset's endpoint narrows the row budget, as the data plane does.
      maxLimit: Math.min(CLOUD_CLIENT_CONTRACT_PROFILE.maxLimit, endpointMax ?? Infinity),
      maxOffset: CLOUD_CLIENT_CONTRACT_PROFILE.maxOffset,
      maxDimensions: CLOUD_CLIENT_CONTRACT_PROFILE.maxDimensions,
      maxMeasures: CLOUD_CLIENT_CONTRACT_PROFILE.maxMeasures,
      maxPredicates: CLOUD_CLIENT_CONTRACT_PROFILE.maxPredicates,
    });
    expect(Object.keys(orders!.filters)).not.toContain("tenantId");
  });

  it("is stable for the same release", () => {
    expect(cloudClientContract(deployment).contentHash).toBe(
      cloudClientContract(deployment).contentHash,
    );
  });
});

describe("the client contract of either contract version", () => {
  it.each([
    ["contract 2", CONTRACT_V2_FIXTURE],
    ["contract 3", CONTRACT_V3_FIXTURE],
  ])("builds, round-trips and hashes stably on %s", (_, contract) => {
    const prepared = cloudClientContract(contract);
    const decoded = decodeProtocolClientContract(prepared.canonical);
    expect(decoded.contentHash).toBe(prepared.contentHash);
    expect(cloudClientContract(contract).contentHash).toBe(prepared.contentHash);
    expect(decoded.endpoints.map((endpoint) => endpoint.path)).toEqual(["/orders"]);
  });

  it("describes a contract 3 release by what client contract 1 can say of it", () => {
    const [orders] = cloudClientContract(CONTRACT_V3_FIXTURE).contract.endpoints;
    // Window, shift and approximate measures have no client contract 1 shape; base ones stay.
    expect(Object.keys(orders!.measures).sort()).toEqual(["paidRevenue", "revenue"]);
    expect(orders?.kind === "dataset" ? orders.defaultMeasures : []).toEqual([
      "revenue",
      "paidRevenue",
    ]);
    // The allow-list is `allowedFilters` on contract 3 and still reaches the client.
    expect(Object.keys(orders!.filters).sort()).toEqual(["createdAt", "status"]);
    expect(orders!.time).toMatchObject({ timezone: true });
    const view = clientContractView(CONTRACT_V3_FIXTURE);
    expect(view.version).toBe(2);
    expect(view.datasets[0]).not.toHaveProperty("segments");
    expect(view.datasets[0]).not.toHaveProperty("alternateTimeFields");
    expect(view.datasets[0]?.defaults).toBeUndefined();
  });

  it("leaves out derived measures over window or shift ones, however deep, so the export holds", () => {
    const derived = (name: string, uses: readonly string[]) => ({
      kind: "derived",
      name,
      uses: uses.map((measure, index) => ({ alias: `m${index}`, measure })),
      expression: {
        kind: "binary",
        operator: "add",
        left: { kind: "reference", name: "m0" },
        right: { kind: "reference", name: uses.length > 1 ? "m1" : "m0" },
      },
    });
    const [orders] = CONTRACT_V3_FIXTURE.datasets;
    const release = {
      ...CONTRACT_V3_FIXTURE,
      datasets: [
        {
          ...orders!,
          measures: [
            ...orders!.measures,
            derived("revenueDoubled", ["revenue"]),
            derived("growth", ["revenue", "revenuePriorYear"]),
            derived("growthAgain", ["growth"]),
          ],
        },
      ],
    } as unknown as typeof CONTRACT_V3_FIXTURE;
    const view = clientContractView(release);
    const names = view.datasets[0]!.measures.map((measure) => String(measure.name));
    expect(names).toContain("revenueDoubled");
    for (const gone of ["revenuePriorYear", "growth", "growthAgain"])
      expect(names).not.toContain(gone);
    expect(liveSchemaHashes("k01-v3-derived-time", release)?.get("orders")).toBeDefined();
  });

  it("leaves out nested and total measures, and derived ones over them", () => {
    const [orders] = CONTRACT_V3_FIXTURE.datasets;
    const release = {
      ...CONTRACT_V3_FIXTURE,
      datasets: [
        {
          ...orders!,
          measures: [
            ...orders!.measures,
            {
              kind: "nested",
              name: "bestDay",
              measure: "revenue",
              grain: [],
              timeGrain: "day",
              then: "max",
            },
            { kind: "total", name: "allRevenue", measure: "revenue", keep: [] },
            {
              kind: "derived",
              name: "bestShare",
              uses: [
                { alias: "best", measure: "bestDay" },
                { alias: "all", measure: "allRevenue" },
              ],
              expression: {
                kind: "binary",
                operator: "divide",
                left: { kind: "reference", name: "best" },
                right: { kind: "reference", name: "all" },
              },
            },
          ],
        },
      ],
    } as unknown as typeof CONTRACT_V3_FIXTURE;
    expect(
      clientContractView(release).datasets[0]!.measures.map((item) => String(item.name)),
    ).toEqual(
      clientContractView(CONTRACT_V3_FIXTURE).datasets[0]!.measures.map((item) =>
        String(item.name),
      ),
    );
    expect(liveSchemaHashes("k01-v3-multi-stage", release)?.get("orders")).toBeDefined();
  });

  it("leaves a contract 2 release as it is", () => {
    expect(clientContractView(CONTRACT_V2_FIXTURE)).toBe(CONTRACT_V2_FIXTURE);
    const [orders] = cloudClientContract(CONTRACT_V2_FIXTURE).contract.endpoints;
    expect(Object.keys(orders!.measures).sort()).toEqual(["customers", "revenue"]);
  });

  it("gives a contract 3 release schema hashes a generated client can pin", () => {
    const hashes = liveSchemaHashes("k01-v3-release", CONTRACT_V3_FIXTURE);
    expect(hashes?.get("orders")).toBe(
      cloudClientContract(CONTRACT_V3_FIXTURE).contract.endpoints[0]!.schemaHash,
    );
    expect(hashes?.get("orders")).not.toBe(
      liveSchemaHashes("k01-v2-release", CONTRACT_V2_FIXTURE)?.get("orders"),
    );
  });
});
