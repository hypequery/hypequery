import { describe, expect, it } from "vitest";
import {
  CONTRACT_V2_FIXTURE,
  CONTRACT_V3_FIXTURE,
} from "@/lib/datasets/contract-versions.fixtures";
import { embedFieldCatalog, type CatalogDataset } from "./field-catalog";
import {
  effectiveSelection,
  permissionSetFormValues,
  permissionSetPayload,
  permissionSetSummary,
  selectionCounts,
  type StoredPermissionSet,
} from "./permission-set-form";

const CATALOG: CatalogDataset[] = [
  {
    name: "shipments",
    tenantScoped: true,
    dimensions: [
      { name: "region", label: "Region", sensitive: false },
      { name: "carrier", label: "Carrier", sensitive: false },
    ],
    measures: [
      { name: "shipments", label: "Shipments", sensitive: false },
      { name: "revenue", label: "Revenue", sensitive: true },
    ],
  },
  { name: "invoices", tenantScoped: false, dimensions: [], measures: [] },
];

const stored: StoredPermissionSet = {
  id: "ps-1",
  name: "shipper",
  label: "Shipper",
  datasets: {
    shipments: { dimensions: "*", measures: ["shipments"] },
    retired: { dimensions: "*", measures: "*" },
  },
  starterPrompts: ["Late carriers?"],
  allowExport: false,
  showQuery: true,
  modelTier: "standard",
  limits: { messagesPerUserPerDay: 20, messagesPerTenantPerDay: 500 },
  revision: 3,
};

describe("permission set form", () => {
  it("offers every published dataset and keeps ones no longer published", () => {
    const values = permissionSetFormValues(stored, CATALOG);
    expect(Object.keys(values.datasets).sort()).toEqual(["invoices", "retired", "shipments"]);
    expect(values.datasets.invoices!.included).toBe(false);
    expect(values.datasets.shipments).toEqual({
      included: true,
      dimensions: { all: true, selected: [] },
      measures: { all: false, selected: ["shipments"] },
    });
  });

  it("round-trips to the API body, dropping hidden datasets and blank prompts", () => {
    const values = permissionSetFormValues(stored, CATALOG);
    values.starterPrompts.push("  ");
    values.label = "  Shipper ";
    expect(permissionSetPayload(values)).toEqual({
      label: "Shipper",
      datasets: {
        shipments: { dimensions: "*", measures: ["shipments"] },
        retired: { dimensions: "*", measures: "*" },
      },
      starterPrompts: ["Late carriers?"],
      allowExport: false,
      showQuery: true,
      modelTier: "standard",
      limits: { messagesPerUserPerDay: 20, messagesPerTenantPerDay: 500 },
    });
  });

  it("starts a new set hidden from everything, with default limits", () => {
    const values = permissionSetFormValues(null, CATALOG);
    expect(permissionSetPayload(values).datasets).toEqual({});
    expect(values.limits).toEqual({ messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 });
    expect(values.showQuery).toBe(true);
  });

  it("counts what a selection shows and hides", () => {
    const values = permissionSetFormValues(stored, CATALOG);
    expect(selectionCounts(values.datasets.shipments!, CATALOG[0])).toEqual({
      dimensions: { shown: 2, hidden: 0 },
      measures: { shown: 1, hidden: 1 },
      segments: { shown: 0, hidden: 0 },
    });
    expect(selectionCounts(values.datasets.invoices!, CATALOG[1]).dimensions).toEqual({
      shown: 0,
      hidden: 0,
    });
  });

  it("summarises a stored set for the list", () => {
    expect(permissionSetSummary(stored.datasets, CATALOG)).toEqual({
      datasets: 2,
      unpublished: ["retired"],
      narrowed: true,
      all: false,
    });
  });

  it("keeps an every-dataset set as one, through the form and back", () => {
    const every = { ...stored, datasets: "*" as const };
    expect(permissionSetSummary(every.datasets, CATALOG)).toMatchObject({ all: true });
    const values = permissionSetFormValues(every, CATALOG);
    expect(values.allDatasets).toBe(true);
    expect(permissionSetPayload(values).datasets).toBe("*");
  });
});

describe("field catalog", () => {
  it("reads datasets, labels, tenant scoping and sensitivity from the contract", () => {
    const catalog = embedFieldCatalog({
      datasets: [
        {
          name: "shipments",
          description: "One row per shipment",
          tenant: { kind: "required", field: "tenant_id" },
          dimensions: [
            { name: "region", label: "Region" },
            { name: "email", sensitivity: "restricted" },
          ],
          measures: [{ name: "shipments" }],
        },
        { name: "fx", tenant: { kind: "not-required" }, dimensions: [], measures: [] },
      ],
    } as never);
    expect(catalog).toEqual([
      {
        name: "shipments",
        description: "One row per shipment",
        tenantScoped: true,
        dimensions: [
          { name: "region", label: "Region", sensitive: false },
          { name: "email", label: "email", sensitive: true },
        ],
        measures: [
          {
            name: "shipments",
            label: "shipments",
            sensitive: false,
            measures: [],
            needsTimeField: false,
          },
        ],
        segments: [],
      },
      { name: "fx", tenantScoped: false, dimensions: [], measures: [], segments: [] },
    ]);
    expect(embedFieldCatalog(undefined)).toEqual([]);
  });
});

describe("the field catalog and selection of either contract version", () => {
  const [v2] = embedFieldCatalog(CONTRACT_V2_FIXTURE);
  const [v3] = embedFieldCatalog(CONTRACT_V3_FIXTURE);
  const select = (dimensions: "*" | string[], measures: "*" | string[]) => ({
    included: true,
    dimensions:
      dimensions === "*" ? { all: true, selected: [] } : { all: false, selected: dimensions },
    measures: measures === "*" ? { all: true, selected: [] } : { all: false, selected: measures },
  });

  it("offers a contract 3 dataset's measure kinds, what they need, and its segments", () => {
    const measures = Object.fromEntries(v3!.measures.map((measure) => [measure.name, measure]));
    expect(measures.revenue7d).toMatchObject({
      kind: "Rolling 7 days",
      measures: ["revenue"],
      needsTimeField: true,
    });
    expect(measures.revenuePriorYear).toMatchObject({ kind: "Shifted 1 year back" });
    expect(measures.revenueRunningTotal).toMatchObject({ kind: "Cumulative" });
    expect(measures.revenueMtd).toMatchObject({ kind: "Month to date" });
    expect(measures.customers).toMatchObject({ kind: "Approximate", needsTimeField: false });
    expect(measures.customers30d).toMatchObject({ kind: "Rolling 30 days (approximate)" });
    expect(measures.revenue).not.toHaveProperty("kind");
    expect(v3!.timeField).toBe("createdAt");
    expect(v3!.segments).toEqual([
      {
        name: "enterprise",
        label: "Enterprise",
        description: "Orders from enterprise-tier customers.",
        sensitive: false,
        dimensions: ["tier"],
      },
    ]);
  });

  it("offers a contract 2 dataset as before, with no segments", () => {
    expect(v2!.segments).toEqual([]);
    expect(v2!.measures.every((measure) => measure.kind === undefined)).toBe(true);
  });

  it("shows a segment only with every dimension its condition reads", () => {
    expect([...effectiveSelection(select("*", "*"), v3).segments]).toEqual(["enterprise"]);
    expect(effectiveSelection(select(["status", "createdAt"], "*"), v3).segments.size).toBe(0);
    expect(selectionCounts(select(["status"], "*"), v3).segments).toEqual({ shown: 0, hidden: 1 });
  });

  it("shows a time measure only with its base measure and the time field", () => {
    const withAll = effectiveSelection(select("*", ["revenue", "revenue7d"]), v3);
    expect([...withAll.measures].sort()).toEqual(["revenue", "revenue7d"]);
    // No base measure: the rolling measure stays hidden, as Core hides it.
    const noBase = effectiveSelection(select("*", ["revenue7d"]), v3);
    expect([...noBase.measures]).toEqual([]);
    expect(noBase.blockedMeasures).toEqual(["revenue7d"]);
    // No time field: every window and shift measure stays hidden.
    const noTime = effectiveSelection(select(["status", "tier"], "*"), v3);
    expect([...noTime.measures].sort()).toEqual(["customers", "paidRevenue", "revenue"]);
    expect(selectionCounts(select(["status", "tier"], "*"), v3).measures).toEqual({
      shown: 3,
      hidden: 5,
    });
  });

  it("counts nothing shown for a dataset left out", () => {
    const hidden = { ...select("*", "*"), included: false };
    expect(selectionCounts(hidden, v3)).toEqual({
      dimensions: { shown: 0, hidden: 6 },
      measures: { shown: 0, hidden: 8 },
      segments: { shown: 0, hidden: 1 },
    });
  });
});
