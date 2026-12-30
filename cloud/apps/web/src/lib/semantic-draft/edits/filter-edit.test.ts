import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { filterEditOf, filterOperatorsFor } from "../contract/filter-input";
import { filterDependents } from "../contract/filter-dependencies";
import { measureEditOf } from "../contract/measure-input";
import { dimensionEditOf } from "../contract/dimension-input";
import { recordingQueryBuilder } from "../recording-query-builder";
import { validateMeasureEdits, measureEditRequestSchema } from "./measure-edit";
import { createDatasetClient, rehydrateProtocolDeploymentContract } from "@hypequery/datasets";
import { datasetAllowedFilters, prepareAuthoredContract } from "@/lib/contracts";
const contract = prepareAuthoredContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      endpoint: {
        access: { kind: "authenticated", roles: [], scopes: [] },
        tenant: { kind: "not-required" },
      },
      dimensions: [
        {
          name: "status",
          type: "string",
          source: { kind: "column", column: "state" },
          filterable: true,
          groupable: true,
        },
      ],
      measures: [{ name: "count", aggregation: "count", field: "id", filters: [] }],
      filters: [
        {
          name: "status_filter",
          field: "status",
          operators: ["eq", "in"],
          label: "Status",
          synonyms: ["stage"],
          sensitivity: "confidential",
        },
      ],
      relationships: [],
    },
  ],
}).contract;
const schema: DiscoveredSchema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "orders",
      supported: true,
      comment: "",
      columns: [
        { name: "state", type: "String", supported: true, comment: "" },
        { name: "id", type: "UInt64", supported: true, comment: "" },
        { name: "created_at", type: "DateTime", supported: true, comment: "" },
        { name: "active", type: "Bool", supported: true, comment: "" },
      ],
    },
  ],
};
const edits = () => datasetAllowedFilters(contract.datasets[0]!).map(filterEditOf);
const validate = (filters = edits(), input = contract) =>
  validateMeasureEdits(
    input,
    schema,
    "orders",
    input.datasets[0]!.measures.map(measureEditOf),
    undefined,
    input.datasets[0]!.dimensions.map(dimensionEditOf),
    filters,
  );
describe("named filter authoring", () => {
  it("executes an authored named filter against its dimension column and enforces its operator allowlist", async () => {
    const result = validate();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const dataset = rehydrateProtocolDeploymentContract(
      prepareAuthoredContract(result.contract).contract,
    ).orders!;
    const { queryBuilder, queries } = recordingQueryBuilder([{ status: "paid", count: "1" }]);
    const client = createDatasetClient({ queryBuilder });
    const response = await client.execute(dataset, {
      dimensions: ["status"],
      measures: ["count"],
      filters: [{ field: "status_filter", operator: "eq", value: "paid" }],
    });
    expect(response.data).toEqual([{ status: "paid", count: "1" }]);
    expect(queries).toHaveLength(1);
    expect(queries[0]!.sql).toMatch(/WHERE .*\bstate = \?/);
    expect(queries[0]!.params).toEqual(["paid"]);
    expect(() =>
      client.execute(dataset, {
        measures: ["count"],
        filters: [{ field: "status_filter", operator: "like", value: "%" }],
      }),
    ).toThrow(/does not allow/);
  });
  it("round-trips identity, semantic metadata and unrelated definitions", () => {
    const result = validate();
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    if (!result.ok) return;
    expect(prepareAuthoredContract(result.contract).identity).toBe(
      prepareAuthoredContract(contract).identity,
    );
    expect(datasetAllowedFilters(result.contract.datasets[0]!)[0]!.synonyms).toEqual(["stage"]);
  });
  it("adds/edits/removes filters and rehydrates the validated contract", () => {
    const next = [
      ...edits(),
      { name: "by_id", field: "id", operators: ["eq", "between"], label: "ID", description: "" },
    ];
    const result = validate(next);
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    if (result.ok)
      expect(() =>
        rehydrateProtocolDeploymentContract(prepareAuthoredContract(result.contract).contract),
      ).not.toThrow();
    expect(validate([]).ok).toBe(true);
    const changed = edits();
    changed[0]!.label = "Order status";
    expect(validate(changed).ok).toBe(true);
  });
  it.each(["name", "field", "operators"])("rejects invalid %s", (field) => {
    const edit = { ...edits()[0]!, [field]: field === "operators" ? [] : "bad field" };
    expect(validate([edit]).ok).toBe(false);
  });
  it("refuses unknown/duplicate operators and original identities", () => {
    expect(validate([{ ...edits()[0]!, operators: ["rawSql"] }]).ok).toBe(false);
    expect(validate([{ ...edits()[0]!, operators: ["eq", "eq"] }]).ok).toBe(false);
    expect(validate([...edits(), ...edits()]).ok).toBe(false);
    expect(validate([{ ...edits()[0]!, originalName: "missing" }]).ok).toBe(false);
  });
  it.each([
    ["id", "like"],
    ["state", "gt"],
    ["active", "between"],
  ])("refuses incompatible %s/%s even outside filter preview", (field, operator) => {
    const result = validate([{ ...edits()[0]!, field, operators: [operator] }]);
    expect(result.ok).toBe(false);
    expect(
      result.issues.some(
        (issue) => issue.path.includes("operators") && issue.message.includes("not supported"),
      ),
    ).toBe(true);
  });
  it("keeps ordering for numbers/timestamps and pattern operators for strings", () => {
    expect(filterOperatorsFor("string")).toContain("like");
    expect(filterOperatorsFor("string")).not.toContain("gt");
    expect(filterOperatorsFor("timestamp")).toContain("between");
    expect(filterOperatorsFor("boolean")).toEqual([
      "eq",
      "neq",
      "in",
      "notIn",
      "isNull",
      "isNotNull",
    ]);
    expect(filterOperatorsFor(null)).toEqual([]);
  });
  it("offers the value-free null checks for every column type", () => {
    for (const type of ["string", "number", "timestamp", "boolean"])
      expect(filterOperatorsFor(type)).toEqual(expect.arrayContaining(["isNull", "isNotNull"]));
  });
  it("refuses rename/deletion used by a measure instead of falling back to a raw column", () => {
    const copy = structuredClone(contract);
    const input = prepareAuthoredContract({
      ...copy,
      datasets: copy.datasets.map((dataset) => ({
        ...dataset,
        measures: [
          {
            ...dataset.measures[0]!,
            filters: [
              {
                kind: "comparison",
                operator: "eq",
                left: { kind: "reference", name: "status_filter" },
                right: { kind: "literal", value: "paid" },
              },
            ],
          },
        ],
      })),
    }).contract;
    expect(filterDependents(input, "orders", "status_filter")).toEqual(["measure count"]);
    const narrowed = validate([{ ...edits()[0]!, operators: ["in"] }], input);
    expect(narrowed.ok).toBe(false);
    expect(narrowed.issues.some((issue) => issue.message.includes("does not allow eq"))).toBe(true);
    for (const filters of [[], [{ ...edits()[0]!, name: "renamed" }]]) {
      const result = validate(filters, input);
      expect(result.ok).toBe(false);
      expect(
        result.issues.some((issue) =>
          issue.message.includes("Cannot delete or rename status_filter"),
        ),
      ).toBe(true);
    }
  });
  it("validates changed dimensions and filters together while preserving the input", () => {
    const dimensions = contract.datasets[0]!.dimensions.map(dimensionEditOf);
    dimensions[0]!.name = "order_status";
    const filters = edits();
    filters[0]!.field = "order_status";
    const before = JSON.stringify(contract);
    const result = validateMeasureEdits(
      contract,
      schema,
      "orders",
      contract.datasets[0]!.measures.map(measureEditOf),
      undefined,
      dimensions,
      filters,
    );
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(JSON.stringify(contract)).toBe(before);
  });
  it("accepts bounded optional filter edits and rejects unknown authoring keys", () => {
    const input = { dataset: "orders", expectedRevision: 1, measures: [], filters: edits() };
    expect(measureEditRequestSchema.safeParse(input).success).toBe(true);
    expect(
      measureEditRequestSchema.safeParse({
        ...input,
        filters: [{ ...edits()[0]!, sql: "SELECT secret" }],
      }).success,
    ).toBe(false);
  });
});
