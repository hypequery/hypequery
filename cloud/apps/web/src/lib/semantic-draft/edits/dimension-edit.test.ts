import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { dimensionEditOf, type DimensionEdit } from "../contract/dimension-input";
import { applyDimensionEdits } from "./dimension-edit";
import { measureEditOf } from "../contract/measure-input";
import { measureEditRequestSchema, validateMeasureEdits } from "./measure-edit";
import { prepareAuthoredContract } from "@/lib/contracts";
type Json = Record<string, ReturnType<typeof JSON.parse>>;
const contract = prepareAuthoredContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      endpoint: {
        access: { kind: "authenticated", roles: ["reader"], scopes: [] },
        tenant: { kind: "not-required" },
      },
      dimensions: [
        {
          name: "status",
          type: "string",
          source: { kind: "column", column: "state" },
          label: "Status",
          description: "Order status",
          filterable: true,
          groupable: true,
          synonyms: ["stage"],
          examples: ["paid"],
          sensitivity: "confidential",
        },
      ],
      measures: [
        { name: "count", aggregation: "count", field: "id", filters: [], label: "Orders" },
      ],
      filters: [],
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
        { name: "id", type: "UInt64", supported: true, comment: "" },
        { name: "state", type: "LowCardinality(String)", supported: true, comment: "" },
        { name: "created_at", type: "DateTime", supported: true, comment: "" },
        { name: "enabled", type: "Bool", supported: true, comment: "" },
        {
          name: "pickup",
          type: "Tuple(city LowCardinality(String), lat Float64)",
          supported: false,
          comment: "",
        },
      ],
    },
  ],
};
const edits = () => contract.datasets[0]!.dimensions.map(dimensionEditOf);
const validate = (dimensions: DimensionEdit[], input = contract) =>
  validateMeasureEdits(
    input,
    schema,
    "orders",
    input.datasets[0]!.measures.map(measureEditOf),
    undefined,
    dimensions,
  );
function changed(mutator: (dataset: Json) => void) {
  const copy = structuredClone(contract);
  mutator(copy.datasets[0]!);
  return prepareAuthoredContract(copy).contract;
}
describe("dimension candidate validation", () => {
  it("round-trips unchanged dimensions and unedited metadata without changing contract identity", () => {
    const result = validate(edits());
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    if (!result.ok) return;
    expect(prepareAuthoredContract(result.contract).identity).toBe(
      prepareAuthoredContract(contract).identity,
    );
    expect(result.contract.datasets[0]!.dimensions[0]!.synonyms).toEqual(["stage"]);
    expect(result.contract.datasets[0]!.endpoint).toEqual(contract.datasets[0]!.endpoint);
  });
  it("adds, edits and removes an unused column dimension while preserving unrelated definitions", () => {
    const next = [
      ...edits(),
      {
        name: "created",
        type: "timestamp",
        field: "created_at",
        label: "Created",
        description: "",
        filterable: true,
        groupable: true,
      },
    ];
    const added = validate(next);
    expect(added.ok, JSON.stringify(added.issues)).toBe(true);
    const updated = edits();
    updated[0]!.label = "State";
    updated[0]!.description = "";
    updated[0]!.filterable = false;
    const edited = validate(updated);
    expect(edited.ok, JSON.stringify(edited.issues)).toBe(true);
    if (edited.ok) {
      expect(edited.contract.datasets[0]!.dimensions[0]!.description).toBeUndefined();
      expect(edited.contract.datasets[0]!.measures).toEqual(contract.datasets[0]!.measures);
    }
    expect(validate([]).ok).toBe(true);
  });
  it.each([
    ["wrong type", { type: "number" }, "type"],
    ["unknown column", { field: "missing" }, "source.column"],
    ["invalid name", { name: "bad name" }, "name"],
    ["unknown original", { originalName: "missing" }, "name"],
  ])("refuses %s without changing the source", (_label, patch, path) => {
    const before = JSON.stringify(contract);
    const result = validate([{ ...edits()[0]!, ...patch }]);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.path.includes(path))).toBe(true);
    expect(JSON.stringify(contract)).toBe(before);
  });
  it("refuses duplicate names and original identities", () => {
    expect(validate([...edits(), { ...edits()[0]! }]).ok).toBe(false);
    expect(validate([...edits(), { ...edits()[0]!, originalName: undefined }]).ok).toBe(false);
  });
  it("validates combined measures, access and dimensions as one candidate", async () => {
    const { accessEditOf } = await import("../contract/access-input");
    const access = accessEditOf(contract.datasets[0]!);
    access.endpoint!.roles = ["developer"];
    const measures = contract.datasets[0]!.measures.map(measureEditOf);
    measures[0]!.label = "New orders";
    const dimensions = edits();
    dimensions[0]!.label = "New status";
    const result = validateMeasureEdits(contract, schema, "orders", measures, access, dimensions);
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    if (result.ok) {
      expect(result.contract.datasets[0]!.dimensions[0]!.label).toBe("New status");
      expect(result.contract.datasets[0]!.measures[0]!.label).toBe("New orders");
    }
  });
  it.each(["defaults", "time", "filter", "measure", "relationship"])(
    "refuses deleting or renaming a dimension used by %s",
    (kind) => {
      const copy = structuredClone(contract);
      // Dependency guards run before protocol/schema validation, including physical-column fallbacks.
      const dataset = copy.datasets[0]! as unknown as Json;
      if (kind === "defaults") dataset.defaults = { dimensions: ["status"] };
      if (kind === "time") dataset.timeField = "status";
      if (kind === "filter")
        dataset.filters = [{ name: "allowed_status", field: "status", operators: ["eq"] }];
      if (kind === "measure")
        dataset.measures[0].filters = [
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "status" },
            right: { kind: "literal", value: "paid" },
          },
        ];
      if (kind === "relationship")
        dataset.relationships = [
          {
            name: "self",
            kind: "belongsTo",
            target: "orders",
            from: "status",
            to: "id",
            queryable: true,
          },
        ];
      for (const dimensions of [[], [{ ...edits()[0]!, name: "renamed" }]])
        expect(
          applyDimensionEdits(copy, 0, dimensions).issues.some((issue) =>
            issue.message.includes("Cannot delete or rename status"),
          ),
        ).toBe(true);
    },
  );
  it("refuses deleting or renaming the tenant key", () => {
    // Dependency guards run before protocol validation, so the endpoint can stay as it is.
    const tenanted = structuredClone(contract);
    (tenanted.datasets[0] as unknown as Json).tenant = { kind: "required", field: "status" };
    for (const dimensions of [[], [{ ...edits()[0]!, name: "renamed" }]])
      expect(
        applyDimensionEdits(tenanted, 0, dimensions).issues.map((issue) => issue.message),
      ).toContain(
        "Cannot delete or rename status: used by tenant key. Update those definitions first.",
      );
  });
  it("refuses removing a default's groupability and preserves SQL-backed definitions unchanged", () => {
    const withDefault = changed((dataset) => {
      dataset.defaults = { dimensions: ["status"] };
    });
    expect(validate([{ ...edits()[0]!, groupable: false }], withDefault).ok).toBe(false);
    const sql = changed((dataset) => {
      dataset.dimensions[0].source = {
        kind: "sql-expression",
        sql: "lower(state)",
        dialect: "clickhouse",
        output: { kind: "string" },
        dependencies: ["state"],
      };
    });
    const unchanged = sql.datasets[0]!.dimensions.map(dimensionEditOf);
    const result = applyDimensionEdits(sql, 0, unchanged);
    expect(result.issues).toEqual([]);
    expect(result.dataset.dimensions).toEqual(sql.datasets[0]!.dimensions);
    expect(
      applyDimensionEdits(sql, 0, [{ ...unchanged[0]!, field: "state" }]).issues,
    ).not.toHaveLength(0);
  });
  it("accepts the bounded dimension input in existing preview requests and rejects unknown keys", () => {
    const request = {
      dataset: "orders",
      expectedRevision: 1,
      measures: contract.datasets[0]!.measures.map(measureEditOf),
      dimensions: edits(),
    };
    expect(measureEditRequestSchema.safeParse(request).success).toBe(true);
    expect(
      measureEditRequestSchema.safeParse({
        ...request,
        dimensions: [{ ...edits()[0]!, sql: "SELECT secret" }],
      }).success,
    ).toBe(false);
  });
  it("adds and edits a tuple-element dimension like a column dimension", () => {
    const city = {
      name: "pickup_city",
      type: "string",
      field: "pickup.city",
      label: "Pickup city",
      description: "",
      filterable: true,
      groupable: true,
    };
    const added = validate([...edits(), city]);
    expect(added.ok, JSON.stringify(added.issues)).toBe(true);
    if (!added.ok) return;
    const dimension = added.contract.datasets[0]!.dimensions[1]!;
    expect(dimension.source).toEqual({
      kind: "sql-expression",
      dialect: "clickhouse",
      sql: "tupleElement(pickup, 'city')",
      output: { kind: "string" },
      dependencies: ["pickup"],
    });
    // Saved, it reads back as the same editable field, and can be renamed and relabelled.
    const reread = added.contract.datasets[0]!.dimensions.map(dimensionEditOf);
    expect(reread[1]!.field).toBe("pickup.city");
    reread[1]!.name = "city";
    reread[1]!.label = "City";
    const renamed = validate(reread, added.contract);
    expect(renamed.ok, JSON.stringify(renamed.issues)).toBe(true);
    if (renamed.ok) expect(renamed.contract.datasets[0]!.dimensions[1]!.name).toBe("city");
  });
  it.each([
    ["the wrong type", { type: "number" }, /Tuple element type is string, not number/],
    ["an unknown element", { field: "pickup.zone" }, /"pickup.zone" is not a tuple element/],
  ])("refuses a tuple element with %s", (_label, patch, message) => {
    const result = validate([
      ...edits(),
      {
        name: "pickup_city",
        type: "string",
        field: "pickup.city",
        label: "",
        description: "",
        filterable: true,
        groupable: true,
        ...patch,
      },
    ]);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.message).join("\n")).toMatch(message);
  });
});
