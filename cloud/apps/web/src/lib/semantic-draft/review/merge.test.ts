import { describe, expect, it } from "vitest";
import {
  prepareProtocolDeploymentContract,
  type ProtocolDeploymentContractAnyVersion,
} from "@hypequery/protocol";
const EMPTY_CONTRACT = prepareProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [],
}).contract;
import { mergeDraftContracts } from "./merge";
import { upgradeContract2To3 } from "@/lib/contracts";

const fixture = () =>
  structuredClone(
    prepareProtocolDeploymentContract({
      kind: "hypequery-deployment",
      version: 2,
      datasets: [
        {
          name: "orders",
          source: "orders",
          description: "Base",
          tenant: { kind: "not-required" },
          dimensions: [],
          measures: [
            { name: "revenue", aggregation: "sum", field: "amount", filters: [], label: "Revenue" },
          ],
          filters: [],
          relationships: [],
          endpoint: {
            access: { kind: "authenticated", roles: ["reader"], scopes: [] },
            tenant: { kind: "not-required" },
          },
        },
      ],
    }).contract,
  );
const field = (model: ProtocolDeploymentContractAnyVersion) => model.datasets[0]!.measures[0]!;
type TestDataset = {
  name: string;
  description?: string | null;
  measures: Record<string, unknown>[];
  dimensions: Record<string, unknown>[];
  endpoint: { access: { roles: string[] } };
  synonyms?: string[];
};
const mutable = (model: ProtocolDeploymentContractAnyVersion) =>
  model as unknown as { datasets: TestDataset[] };
const merge = (
  base: ProtocolDeploymentContractAnyVersion,
  ours: ProtocolDeploymentContractAnyVersion,
  theirs: ProtocolDeploymentContractAnyVersion,
) => mergeDraftContracts(base, ours, theirs);

describe("three-way draft contract merge", () => {
  it("takes Production when the draft is unchanged and keeps local edits when Production is unchanged", () => {
    const b = fixture(),
      o = fixture(),
      t = fixture();
    mutable(t).datasets[0]!.description = "Production";
    expect(merge(b, o, t).contract).toEqual(upgradeContract2To3(t));
    expect(merge(b, t, o).contract).toEqual(upgradeContract2To3(t));
  });
  it("merges independent properties of the same named measure", () => {
    const b = fixture(),
      o = fixture(),
      t = fixture();
    mutable(o).datasets[0]!.measures[0]!.label = "Sales";
    mutable(t).datasets[0]!.measures[0]!.description = "All orders";
    const result = merge(b, o, t);
    expect(result.resolved).toBe(true);
    expect(
      (result.contract as ProtocolDeploymentContractAnyVersion).datasets[0]!.measures[0],
    ).toMatchObject({
      label: "Sales",
      description: "All orders",
    });
  });
  it("records a same-property conflict with all three values and stable named path", () => {
    const b = fixture(),
      o = fixture(),
      t = fixture();
    mutable(o).datasets[0]!.measures[0]!.label = "Ours";
    mutable(t).datasets[0]!.measures[0]!.label = "Theirs";
    const result = merge(b, o, t);
    expect(result.resolved).toBe(false);
    expect(result.unresolved).toEqual([
      {
        id: JSON.stringify(["datasets", "orders", "measures", "revenue", "label"]),
        path: ["datasets", "orders", "measures", "revenue", "label"],
        base: { present: true, value: "Revenue" },
        draft: { present: true, value: "Ours" },
        published: { present: true, value: "Theirs" },
      },
    ]);
    for (const choice of ["draft", "published"] as const) {
      const resolved = mergeDraftContracts(b, o, t, { [result.conflicts[0]!.id]: choice });
      expect(resolved.resolved).toBe(true);
      expect(
        (resolved.contract as ProtocolDeploymentContractAnyVersion).datasets[0]!.measures[0]!.label,
      ).toBe(choice === "draft" ? "Ours" : "Theirs");
    }
  });
  it("accepts identical concurrent edits without a conflict", () => {
    const b = fixture(),
      o = fixture();
    mutable(o).datasets[0]!.description = "Same";
    expect(merge(b, o, structuredClone(o)).conflicts).toEqual([]);
  });
  it("matches named entities instead of array indexes and retains independent additions", () => {
    const b = fixture(),
      o = fixture(),
      t = fixture();
    mutable(o).datasets[0]!.measures.unshift({ ...field(b), name: "local", field: "local_amount" });
    mutable(t).datasets[0]!.measures[0]!.label = "New revenue";
    mutable(t).datasets[0]!.measures.push({ ...field(b), name: "remote", field: "remote_amount" });
    const result = merge(b, o, t);
    expect(result.resolved).toBe(true);
    expect(
      (result.contract as ProtocolDeploymentContractAnyVersion).datasets[0]!.measures.map((m) => [
        m.name,
        m.label,
      ]),
    ).toEqual([
      ["local", "Revenue"],
      ["revenue", "New revenue"],
      ["remote", "Revenue"],
    ]);
  });
  it("conflicts on different additions with the same name instead of blending them", () => {
    const b = fixture(),
      o = fixture(),
      t = fixture();
    mutable(o).datasets[0]!.dimensions.push({
      name: "status",
      type: "string",
      source: { kind: "column", column: "state" },
    });
    mutable(t).datasets[0]!.dimensions.push({
      name: "status",
      type: "string",
      source: { kind: "column", column: "status" },
    });
    const result = merge(b, o, t);
    expect(result.conflicts[0]!.path).toEqual(["datasets", "orders", "dimensions", "status"]);
    expect(result.conflicts[0]!.base).toEqual({ present: false });
  });
  it.each(["draft", "published"] as const)(
    "conflicts on delete versus edit, and honors %s including absence",
    (choice) => {
      const b = fixture(),
        o = fixture(),
        t = fixture();
      mutable(o).datasets[0]!.measures = [];
      mutable(t).datasets[0]!.measures[0]!.label = "Changed";
      const conflict = merge(b, o, t).conflicts[0]!;
      expect(conflict.draft).toEqual({ present: false });
      const result = mergeDraftContracts(b, o, t, { [conflict.id]: choice });
      expect(
        (result.contract as ProtocolDeploymentContractAnyVersion).datasets[0]!.measures,
      ).toHaveLength(choice === "draft" ? 0 : 1);
    },
  );
  it("retains deletion against an unchanged entity and identical deletions", () => {
    const b = fixture(),
      o = fixture(),
      t = fixture();
    mutable(o).datasets[0]!.measures = [];
    expect(merge(b, o, t).contract).toEqual(upgradeContract2To3(o));
    expect(merge(b, o, structuredClone(o)).resolved).toBe(true);
  });
  it("treats role lists atomically and never unions concurrent access changes", () => {
    const b = fixture(),
      o = fixture(),
      t = fixture();
    mutable(o).datasets[0]!.endpoint.access.roles = ["finance"];
    mutable(t).datasets[0]!.endpoint.access.roles = ["admin"];
    const result = merge(b, o, t);
    expect(result.resolved).toBe(false);
    expect(result.conflicts[0]!.path).toEqual([
      "datasets",
      "orders",
      "endpoint",
      "access",
      "roles",
    ]);
  });
  it("treats ordered expression arguments and metadata lists atomically", () => {
    const b = fixture(),
      o = fixture(),
      t = fixture();
    for (const model of [b, o, t]) mutable(model).datasets[0]!.synonyms = ["base"];
    mutable(o).datasets[0]!.synonyms = ["base", "ours"];
    mutable(t).datasets[0]!.synonyms = ["base", "theirs"];
    expect(merge(b, o, t).conflicts[0]!.path).toEqual(["datasets", "orders", "synonyms"]);
  });
  it("keeps an entity rename explicit when Production also edited the old name", () => {
    const b = fixture(),
      o = fixture(),
      t = fixture();
    mutable(o).datasets[0]!.measures[0]!.name = "sales";
    mutable(t).datasets[0]!.measures[0]!.label = "Remote";
    expect(merge(b, o, t).conflicts[0]!.path).toEqual([
      "datasets",
      "orders",
      "measures",
      "revenue",
    ]);
  });
  it("handles dataset removal versus changes at the whole dataset boundary", () => {
    const b = fixture(),
      t = fixture();
    mutable(t).datasets[0]!.description = "Changed";
    expect(merge(b, EMPTY_CONTRACT, t).conflicts[0]!.path).toEqual(["datasets", "orders"]);
  });
  it("merges first-publication additions using the empty base", () => {
    const o = fixture(),
      t = fixture();
    mutable(t).datasets[0]!.name = "customers";
    const result = merge(EMPTY_CONTRACT, o, t);
    expect(result.resolved).toBe(true);
    expect(
      (result.contract as ProtocolDeploymentContractAnyVersion).datasets.map((d) => d.name),
    ).toEqual(["orders", "customers"]);
  });
  it("distinguishes missing from null in conflict snapshots", () => {
    const b = fixture(),
      o = fixture(),
      t = fixture();
    mutable(b).datasets[0]!.description = null;
    delete mutable(o).datasets[0]!.description;
    mutable(t).datasets[0]!.description = "New";
    const result = merge(b, o, t);
    expect(result.conflicts[0]!.base).toEqual({ present: true, value: null });
    expect(result.conflicts[0]!.draft).toEqual({ present: false });
  });
  it("refuses stale or unknown conflict decisions", () => {
    expect(() =>
      mergeDraftContracts(fixture(), fixture(), fixture(), { unknown: "draft" }),
    ).toThrow(/no longer matches/);
  });
  it("does not mutate inputs or share output objects with inputs", () => {
    const b = fixture(),
      o = fixture(),
      t = fixture();
    mutable(o).datasets[0]!.description = "Local";
    const snapshots = [b, o, t].map((model) => JSON.stringify(model));
    const result = merge(b, o, t);
    mutable(result.contract as ProtocolDeploymentContractAnyVersion).datasets[0]!.description =
      "After";
    expect([b, o, t].map((model) => JSON.stringify(model))).toEqual(snapshots);
  });
});
