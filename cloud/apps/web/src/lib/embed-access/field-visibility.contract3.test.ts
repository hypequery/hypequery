import { describe, expect, it } from "vitest";
import {
  CONTRACT_V2_FIXTURE,
  CONTRACT_V3_FIXTURE,
} from "@/lib/datasets/contract-versions.fixtures";
import type { AnyDataset } from "@/lib/contracts";
import { expandPermissionDatasets } from "./expand-permission-datasets";
import {
  fieldVisibilityFor,
  impliedFilterNames,
  queryUsesOnlyVisibleFields,
  visibleFieldsOf,
} from "./field-visibility";
import { analysisHiddenFromViewer } from "@/lib/analyses/permission";
import { reachesOnlyAllowedDatasets } from "./relationship-references";
import type { EmbedPermissionSetDatasets } from "./types";

const v2 = CONTRACT_V2_FIXTURE.datasets[0]! as AnyDataset;
const v3 = CONTRACT_V3_FIXTURE.datasets[0]! as AnyDataset;
const impliedV2 = impliedFilterNames(v2);
const impliedV3 = impliedFilterNames(v3);
const visibleOf = (
  dataset: AnyDataset,
  dimensions: "*" | readonly string[],
  measures: "*" | readonly string[] = "*",
) => {
  const permission: EmbedPermissionSetDatasets = { orders: { dimensions, measures } };
  return visibleFieldsOf(dataset, new Map([["orders", dataset]]), permission)!;
};

describe("an end user's fields on either contract version", () => {
  it("reads the filter allow-list on both versions", () => {
    for (const dataset of [v2, v3])
      expect([...visibleOf(dataset, ["status"]).filters]).toEqual(["status"]);
  });

  it("lets a segment be applied only with every dimension it reads", () => {
    const all = visibleOf(v3, "*");
    expect(
      queryUsesOnlyVisibleFields(
        { measures: ["revenue"], segments: ["enterprise"] },
        all,
        impliedV3,
      ),
    ).toBe(true);
    // `tier` is hidden, so the segment over it is too: applying it would probe tier.
    const noTier = visibleOf(v3, ["status", "customerId", "createdAt"]);
    expect(
      queryUsesOnlyVisibleFields(
        { measures: ["revenue"], segments: ["enterprise"] },
        noTier,
        impliedV3,
      ),
    ).toBe(false);
    // A contract 2 dataset has no segments to apply.
    expect(
      queryUsesOnlyVisibleFields(
        { measures: ["revenue"], segments: ["enterprise"] },
        visibleOf(v2, "*"),
        impliedV2,
      ),
    ).toBe(false);
  });

  it("shows a shared tile with a segment to a viewer who may apply it (and hides it otherwise)", () => {
    const document = {
      version: 1 as const,
      title: "Enterprise revenue",
      filters: [],
      tiles: [
        {
          id: "t1",
          title: "Revenue",
          dataset: "orders",
          query: { measures: ["revenue"], segments: ["enterprise"] },
          chart: { type: "kpi" as const },
        },
      ],
    };
    const deployment = CONTRACT_V3_FIXTURE as never;
    const viewer = (dimensions: "*" | readonly string[]) => ({
      orders: { dimensions, measures: "*" as const },
    });
    expect(analysisHiddenFromViewer(document, viewer("*"), deployment)).toBe(false);
    expect(
      analysisHiddenFromViewer(document, viewer(["status", "customerId", "createdAt"]), deployment),
    ).toBe(true);
    // A segment the contract no longer has is drift, shown broken, not hidden.
    const gone = {
      ...document,
      tiles: [{ ...document.tiles[0]!, query: { measures: ["revenue"], segments: ["removed"] } }],
    };
    expect(analysisHiddenFromViewer(gone, viewer("*"), deployment)).toBe(false);
  });

  it("hides a window or shift measure without its base measure or the time field", () => {
    expect([...visibleOf(v3, "*", ["revenue7d"]).measures]).toEqual([]);
    const noTime = visibleOf(v3, ["status", "tier"]);
    expect(noTime.measures.has("revenuePriorYear")).toBe(false);
    expect(queryUsesOnlyVisibleFields({ measures: ["revenuePriorYear"] }, noTime, impliedV3)).toBe(
      false,
    );
    expect(
      queryUsesOnlyVisibleFields(
        { measures: ["revenue7d"], by: "day" },
        visibleOf(v3, "*"),
        impliedV3,
      ),
    ).toBe(true);
  });

  it("checks a time key against the visible dimensions", () => {
    const noShipped = visibleOf(v3, ["status", "createdAt"]);
    expect(
      queryUsesOnlyVisibleFields(
        { measures: ["revenue"], by: "day", timeKey: "shippedAt" },
        noShipped,
        impliedV3,
      ),
    ).toBe(false);
    expect(
      queryUsesOnlyVisibleFields(
        { measures: ["revenue"], by: "day", timeKey: "shippedAt" },
        visibleOf(v3, "*"),
        impliedV3,
      ),
    ).toBe(true);
    expect(
      queryUsesOnlyVisibleFields(
        { measures: ["revenue"], by: "day", fill: true },
        noShipped,
        impliedV3,
      ),
    ).toBe(true);
    expect(
      queryUsesOnlyVisibleFields(
        { measures: ["revenue"], fill: true },
        visibleOf(v3, ["status"]),
        impliedV3,
      ),
    ).toBe(false);
  });

  it("checks calculations, limitBy and other against the visible fields", () => {
    const visible = visibleOf(v3, ["status", "createdAt"], ["revenue"]);
    const share = { name: "revenueShare", share: { measure: "revenue", of: ["status"] } };
    expect(
      queryUsesOnlyVisibleFields(
        {
          dimensions: ["status"],
          measures: ["revenue"],
          calculations: [share],
          orderBy: [{ field: "revenueShare", direction: "desc" }],
          limitBy: { n: 3, by: ["status"] },
        },
        visible,
        impliedV3,
      ),
    ).toBe(true);
    const hiddenMeasure = { name: "c", share: { measure: "paidRevenue" } };
    expect(queryUsesOnlyVisibleFields({ calculations: [hiddenMeasure] }, visible, impliedV3)).toBe(
      false,
    );
    expect(
      queryUsesOnlyVisibleFields(
        { calculations: [{ name: "r", rank: { measure: "revenue", within: ["tier"] } }] },
        visible,
        impliedV3,
      ),
    ).toBe(false);
    expect(
      queryUsesOnlyVisibleFields(
        { other: { dimension: "tier", n: 5, measure: "revenue" } },
        visible,
        impliedV3,
      ),
    ).toBe(false);
    // A nested calculation's grain (RFC 0032) groups by dimensions the query doesn't select.
    const nested = (grain: string[]) => ({
      calculations: [{ name: "n", nested: { measure: "revenue", grain, then: "avg" } }],
    });
    expect(queryUsesOnlyVisibleFields(nested(["status"]), visible, impliedV3)).toBe(true);
    expect(queryUsesOnlyVisibleFields(nested(["tier"]), visible, impliedV3)).toBe(false);
    const where = [{ field: "tier", operator: "eq", value: "x" }];
    expect(
      queryUsesOnlyVisibleFields(
        { calculations: [{ name: "f", filter: { measure: "revenue", where } }] },
        visible,
        impliedV3,
      ),
    ).toBe(false);
  });

  it("checks flat filters and their groups, not only expressions", () => {
    const visible = visibleOf(v3, ["status", "createdAt"]);
    expect(
      queryUsesOnlyVisibleFields(
        { filters: [{ or: [{ field: "status", operator: "eq", value: "paid" }] }] },
        visible,
        impliedV3,
      ),
    ).toBe(true);
    expect(
      queryUsesOnlyVisibleFields(
        { filters: [{ not: { field: "customerId", operator: "eq", value: "c1" } }] },
        visible,
        impliedV3,
      ),
    ).toBe(false);
    expect(
      queryUsesOnlyVisibleFields(
        { filters: [{ field: "createdAt", operator: "inDateRange", value: "last 30 days" }] },
        visible,
        impliedV3,
      ),
    ).toBe(true);
  });

  it("trims the executor's record to the release's names, time measures included", () => {
    const release = new Map([["orders", v3]]);
    const record = fieldVisibilityFor(v3, release, {
      orders: { dimensions: ["status", "gone"], measures: ["revenue7d", "gone"] },
    });
    expect(record.datasets.orders).toEqual({ dimensions: ["status"], measures: ["revenue7d"] });
  });

  it("expands every-dataset to each dataset of either version", () => {
    for (const deployment of [CONTRACT_V2_FIXTURE, CONTRACT_V3_FIXTURE])
      expect(expandPermissionDatasets("*", deployment)).toEqual({
        orders: { dimensions: "*", measures: "*" },
      });
  });

  it("reads relationship references in flat filters and calculations", () => {
    const withCustomer = {
      ...v3,
      relationships: [
        {
          name: "customer",
          kind: "belongsTo",
          target: "customers",
          from: "customerId",
          to: "id",
          queryable: true,
        },
      ],
    } as unknown as AnyDataset;
    const allowed = new Set(["orders"]);
    expect(
      reachesOnlyAllowedDatasets(
        withCustomer,
        { filters: [{ field: "customer.region", operator: "eq", value: "EU" }] },
        allowed,
      ),
    ).toBe(false);
    expect(
      reachesOnlyAllowedDatasets(
        withCustomer,
        { calculations: [{ name: "s", share: { measure: "customer.count" } }] },
        allowed,
      ),
    ).toBe(false);
    expect(reachesOnlyAllowedDatasets(withCustomer, { measures: ["revenue"] }, allowed)).toBe(true);
  });
});
