import { describe, expect, it } from "vitest";
import { type ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { selectPassingMeasures, type PublicationCheck } from "./partial-selection";
import {
  measureConfirmationFingerprint,
  type MeasureConfirmation,
} from "../checks/measure-confirmations";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { prepareAuthoredContract } from "@/lib/contracts";
const measure = (name: string) => ({
  name,
  aggregation: "sum",
  field: "amount",
  filters: [],
  label: name,
  description: name,
});
const base = (name = "orders") => ({
  name,
  description: name,
  source: name,
  tenant: { kind: "not-required" },
  dimensions: [
    {
      name: "id",
      type: "string",
      source: { kind: "column", column: "id" },
      filterable: true,
      groupable: true,
      label: "ID",
      description: "ID",
    },
  ],
  measures: [measure("good"), measure("bad")],
  filters: [
    {
      name: "status_filter",
      field: "id",
      operators: ["eq"],
      label: "Status",
      description: "Status",
    },
  ],
  relationships: [],
  endpoint: {
    access: { kind: "authenticated", roles: ["finance"], scopes: ["revenue:read"] },
    tenant: { kind: "not-required" },
    path: "/custom/revenue",
    maxLimit: 7,
  },
  defaults: { dimensions: ["id"] },
});
const valid = (datasets: unknown[]) =>
  prepareAuthoredContract({ kind: "hypequery-deployment", version: 2, datasets }).contract;
const check = (
  dataset: string,
  name: string,
  id = "M1",
  extra: Partial<PublicationCheck> = {},
): PublicationCheck => ({
  dataset,
  measure: name,
  check: id,
  applicable: true,
  outcome: "passed",
  reason: "Verified",
  fingerprint: "current",
  proof: { result: "42" },
  ...extra,
});
const proofs = (contract: ProtocolDeploymentContractAnyVersion) =>
  contract.datasets.flatMap((dataset) =>
    dataset.measures.flatMap((measure) => [
      check(dataset.name, measure.name),
      check(dataset.name, measure.name, "M2"),
    ]),
  );
/** One measure on a dataset every request filters to a tenant. */
const tenantScoped = () =>
  valid([
    {
      ...base(),
      measures: [measure("good")],
      tenant: { kind: "required", field: "id" },
      endpoint: {
        ...base().endpoint,
        tenant: { kind: "required", mode: "auto-inject", column: "id" },
      },
    },
  ]);
const select = (contract: ProtocolDeploymentContractAnyVersion, checks = proofs(contract)) =>
  selectPassingMeasures({ contract, checks, fingerprint: "current", gates: [] });
describe("per-measure publication projection", () => {
  it("holds failures and missing/skipped/stale proof, retaining independently passed measures", () => {
    const contract = valid([base()]);
    for (const proof of [
      check("orders", "bad", "M2", { outcome: "failed" }),
      check("orders", "bad", "M2", { outcome: "skipped" }),
      check("orders", "bad", "M2", { fingerprint: "stale" }),
      check("orders", "bad", "M2", { proof: null }),
    ]) {
      const result = select(contract, [
        check("orders", "good"),
        check("orders", "good", "M2"),
        check("orders", "bad"),
        proof,
      ]);
      expect(result.ready).toEqual([{ dataset: "orders", measure: "good" }]);
      expect(result.held[0]?.measure).toBe("bad");
      expect(result.contract?.datasets[0]?.measures.map((measure) => measure.name)).toEqual([
        "good",
      ]);
    }
    expect(select(contract, []).contract).toBeNull();
  });
  it("holds the complete derived dependency closure and links the original issue", () => {
    const contract = valid([
      {
        ...base(),
        measures: [
          measure("good"),
          measure("bad"),
          {
            name: "ratio",
            kind: "derived",
            uses: [
              { alias: "numerator", measure: "bad" },
              { alias: "denominator", measure: "good" },
            ],
            expression: {
              kind: "binary",
              operator: "divide",
              left: { kind: "reference", name: "numerator" },
              right: { kind: "reference", name: "denominator" },
            },
            label: "Ratio",
            description: "Ratio",
          },
        ],
      },
    ]);
    const result = selectPassingMeasures({
      contract,
      checks: proofs(contract),
      fingerprint: "current",
      gates: [
        {
          gate: "execution",
          ok: false,
          issues: [{ path: "$.datasets[0].measures[1]", message: "Failed reconciliation" }],
        },
      ],
      issues: [{ id: "issue:orders", measures: ["orders.bad", "orders.ratio"] }],
    });
    expect(result.held.find((held) => held.measure === "ratio")?.reasons).toContain(
      "Depends on held measure orders.bad.",
    );
    expect(result.held.every((held) => held.issueIds.includes("issue:orders"))).toBe(true);
  });
  it("preserves named filters, custom endpoint, access, tenant, dimensions and defaults exactly", () => {
    const contract = valid([base()]);
    const result = select(
      contract,
      proofs(contract).filter((proof) => proof.measure === "good"),
    );
    expect(result.contract?.datasets[0]).toEqual({
      ...contract.datasets[0],
      measures: [contract.datasets[0]!.measures[0]],
    });
    expect(contract.datasets[0]?.measures).toHaveLength(2);
  });
  it("retains relationship dependency closure without exposing lookup endpoints or held target measures", () => {
    const source = {
      ...base(),
      relationships: [
        {
          name: "customer",
          kind: "belongsTo",
          target: "customers",
          from: "id",
          to: "id",
          queryable: true,
        },
      ],
    };
    const contract = valid([source, base("customers")]);
    const result = select(contract, [
      ...proofs(contract).filter((proof) => proof.dataset === "orders" && proof.measure === "good"),
      check("orders", "good", "J1", { relationship: "customer" }),
    ]);
    expect(result.contract?.datasets.map((dataset) => dataset.name)).toEqual([
      "orders",
      "customers",
    ]);
    expect(result.contract?.datasets[1]?.measures).toEqual([]);
    expect(result.contract?.datasets[1]?.endpoint).toBeUndefined();
    expect(result.contract?.datasets[0]?.relationships).toEqual(
      contract.datasets[0]?.relationships,
    );
    expect(select(contract).contract?.datasets.map((dataset) => dataset.name)).toEqual([
      "customers",
    ]); // orders held without J1; independent customers can publish
  });
  it("does not promote an unverified tenant dataset, structural failures or dependency targets", () => {
    const contract = valid([
      {
        ...base(),
        tenant: { kind: "required", field: "id" },
        endpoint: {
          ...base().endpoint,
          tenant: { kind: "required", mode: "auto-inject", column: "id" },
        },
      },
    ]);
    expect(select(contract).contract).toBeNull();
    const two = valid([
      {
        ...base(),
        relationships: [
          {
            name: "customer",
            kind: "belongsTo",
            target: "customers",
            from: "id",
            to: "id",
            queryable: true,
          },
        ],
      },
      base("customers"),
    ]);
    expect(
      selectPassingMeasures({
        contract: two,
        checks: proofs(two),
        fingerprint: "current",
        gates: [
          {
            gate: "schema",
            ok: false,
            issues: [{ path: "$.datasets[1].filters[0]", message: "Unsupported filter" }],
          },
        ],
      }).contract,
    ).toBeNull();
  });
  it("refuses partial removal/change of any existing published behavior; additive measures remain possible", () => {
    const contract = valid([base()]);
    const checks = proofs(contract).filter((proof) => proof.measure === "good");
    expect(
      selectPassingMeasures({
        contract,
        checks,
        fingerprint: "current",
        gates: [],
        published: contract,
      }).contract,
    ).toBeNull();
    const published = valid([{ ...base(), measures: [measure("good")] }]);
    const result = selectPassingMeasures({
      contract,
      checks: proofs(contract),
      fingerprint: "current",
      gates: [],
      published,
    });
    expect(result.contract).toEqual(contract);
  });
});

describe("published behaviour comparison", () => {
  /** The same value with every object's keys in reverse order, as a stored release may hold it. */
  const reversed = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(reversed)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value)
              .reverse()
              .map(([key, item]) => [key, reversed(item)]),
          )
        : value;
  it("ignores key order between the published release and the projected draft", () => {
    const contract = valid([base()]);
    const published = reversed(
      valid([{ ...base(), measures: [measure("good")] }]),
    ) as ProtocolDeploymentContractAnyVersion;
    expect(JSON.stringify(published.datasets[0])).not.toBe(
      JSON.stringify({ ...contract.datasets[0], measures: [contract.datasets[0]!.measures[0]] }),
    );
    const result = selectPassingMeasures({
      contract,
      checks: proofs(contract).filter((proof) => proof.measure === "good"),
      fingerprint: "current",
      gates: [],
      published,
    });
    expect(result.blockingReasons).toEqual([]);
    expect(result.ready).toEqual([{ dataset: "orders", measure: "good" }]);
  });
});

describe("confirming measures the app cannot verify", () => {
  const schema = {
    database: "analytics",
    truncated: false,
    tables: [
      {
        name: "orders",
        comment: "",
        supported: true,
        engine: "MergeTree",
        columns: [{ name: "amount", type: "Decimal(18, 2)", comment: "", supported: true }],
      },
    ],
  } as DiscoveredSchema;
  const contract = valid([base()]);
  const noVerifier = (name: string) =>
    check("orders", name, "M2", {
      outcome: "skipped",
      coverage: "no-verifier",
      reason: "No independent second route is implemented for this measure.",
      proof: null,
    });
  const checks = [
    check("orders", "good"),
    check("orders", "bad"),
    noVerifier("good"),
    check("orders", "bad", "M2", { outcome: "skipped", reason: "Budget exhausted", proof: null }),
  ];
  const run = (confirmations: MeasureConfirmation[] = [], model = contract) =>
    selectPassingMeasures({
      contract: model,
      checks,
      fingerprint: "current",
      gates: [],
      schema,
      confirmations,
    });
  const confirmation = (model = contract): MeasureConfirmation => ({
    dataset: "orders",
    measure: "good",
    checks: ["M2"],
    fingerprint: measureConfirmationFingerprint(model, schema, "orders", "good")!,
    userId: "member",
    at: "2026-10-25T00:00:00Z",
  });

  it("offers confirmation only where the sole gap is a missing verifier", () => {
    const { held, ready } = run();
    expect(ready).toEqual([]);
    expect(held.find((item) => item.measure === "good")).toMatchObject({
      needsConfirmation: ["M2"],
      confirmable: true,
    });
    // An unfinished check may pass on a rerun, so it cannot be confirmed away.
    expect(held.find((item) => item.measure === "bad")).toMatchObject({
      needsConfirmation: [],
      confirmable: false,
    });
  });

  it("publishes a confirmed measure and reports what it skipped", () => {
    const result = run([confirmation()]);
    expect(result.ready).toEqual([{ dataset: "orders", measure: "good", confirmed: ["M2"] }]);
    expect(result.contract?.datasets[0]?.measures.map((item) => item.name)).toEqual(["good"]);
  });

  it("lets a tenant-scoped measure publish once M1, M2 and S1 are confirmed", () => {
    const scoped = valid([
      {
        ...base(),
        measures: [measure("good")],
        tenant: { kind: "required", field: "id" },
        endpoint: {
          ...base().endpoint,
          tenant: { kind: "required", mode: "auto-inject", column: "id" },
        },
      },
    ]);
    const tenantCells = ["M1", "M2"].map((id) =>
      check("orders", "good", id, {
        outcome: "skipped",
        coverage: "no-verifier",
        reason: "Tenant-specific verification is not implemented.",
        proof: null,
      }),
    );
    const select = (confirmations: MeasureConfirmation[]) =>
      selectPassingMeasures({
        contract: scoped,
        checks: tenantCells,
        fingerprint: "current",
        gates: [],
        schema,
        confirmations,
      });
    const held = select([]).held[0]!;
    expect(held).toMatchObject({ confirmable: true });
    expect([...held.needsConfirmation].sort()).toEqual(["M1", "M2", "S1"]);
    const confirmed = select([
      {
        ...confirmation(scoped),
        checks: held.needsConfirmation,
      },
    ]);
    expect(confirmed.ready[0]?.confirmed?.sort()).toEqual(["M1", "M2", "S1"]);
    expect(confirmed.contract).not.toBeNull();
  });
  it("publishes a tenant-scoped measure on per-tenant proof without a confirmation", () => {
    const scoped = tenantScoped();
    const cells = ["M1", "M2", "S1"].map((id) => check("orders", "good", id));
    const result = selectPassingMeasures({
      contract: scoped,
      checks: cells,
      fingerprint: "current",
      gates: [],
      schema,
    });
    expect(result.ready).toEqual([{ dataset: "orders", measure: "good" }]);
    expect(result.held).toEqual([]);
  });
  it("holds a measure whose rows are outside every tenant, and never as confirmable", () => {
    const scoped = tenantScoped();
    const cells = [
      check("orders", "good", "M1"),
      check("orders", "good", "M2"),
      check("orders", "good", "S1", {
        outcome: "failed",
        reason: "3 rows this measure counts have no tenant value.",
      }),
    ];
    const held = selectPassingMeasures({
      contract: scoped,
      checks: cells,
      fingerprint: "current",
      gates: [],
      schema,
    }).held[0]!;
    expect(held.reasons.join(" ")).toMatch(/S1: 3 rows/);
    expect(held.confirmable).toBe(false);
  });
  it("never lets a confirmation clear a failed check", () => {
    const failed = checks.map((cell) =>
      cell.measure === "good" && cell.check === "M2"
        ? { ...cell, outcome: "failed" as const, coverage: undefined }
        : cell,
    );
    const result = selectPassingMeasures({
      contract,
      checks: failed,
      fingerprint: "current",
      gates: [],
      schema,
      confirmations: [confirmation()],
    });
    expect(result.ready).toEqual([]);
    expect(result.held.find((item) => item.measure === "good")?.confirmable).toBe(false);
  });

  it("expires a confirmation when the measure's definition changes", () => {
    const edited = valid([
      { ...base(), measures: [{ ...measure("good"), aggregation: "avg" }, measure("bad")] },
    ]);
    expect(run([confirmation()], edited).ready).toEqual([]);
    // Unrelated edits keep it valid.
    const renamed = valid([
      { ...base(), measures: [measure("good"), { ...measure("bad"), label: "Other" }] },
    ]);
    expect(run([confirmation()], renamed).ready).toEqual([
      { dataset: "orders", measure: "good", confirmed: ["M2"] },
    ]);
  });
});
