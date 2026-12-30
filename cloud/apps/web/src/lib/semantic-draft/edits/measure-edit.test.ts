import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { accessEditOf } from "../contract/access-input";
import { measureEditOf } from "../contract/measure-input";
import { validateMeasureEdits } from "./measure-edit";
import { prepareAuthoredContract, upgradeContract2To3 } from "@/lib/contracts";

const contract = prepareAuthoredContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      dimensions: [],
      filters: [],
      relationships: [],
      endpoint: {
        access: { kind: "authenticated", roles: ["reader"], scopes: ["orders:read"] },
        tenant: { kind: "not-required" },
      },
      measures: [
        {
          name: "revenue",
          aggregation: "sum",
          field: "amount",
          filters: [],
          label: "Revenue",
          currency: "EUR",
          unit: "euros",
          sensitivity: "confidential",
          synonyms: ["sales"],
          examples: ["Annual revenue"],
        },
        { name: "orders", aggregation: "count", field: "id", filters: [] },
        {
          name: "average",
          kind: "derived",
          uses: [
            { alias: "sales", measure: "revenue" },
            { alias: "count", measure: "orders" },
          ],
          expression: {
            kind: "binary",
            operator: "divide",
            left: { kind: "reference", name: "sales" },
            right: {
              kind: "call",
              function: "nullIfZero",
              args: [{ kind: "reference", name: "count" }],
            },
          },
        },
      ],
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
        { name: "amount", type: "Float64", supported: true, comment: "" },
        { name: "id", type: "UInt64", supported: true, comment: "" },
        { name: "status", type: "String", supported: true, comment: "" },
      ],
    },
  ],
};
const edits = () => contract.datasets[0]!.measures.map(measureEditOf);

describe("draft measure edits", () => {
  it("round-trips unedited definitions, aliases, metadata and access without changing identity", () => {
    const result = validateMeasureEdits(contract, schema, "orders", edits());
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    if (!result.ok) return;
    expect(prepareAuthoredContract(result.contract).identity).toBe(
      prepareAuthoredContract(contract).identity,
    );
    expect(result.references).toEqual([
      { columns: ["amount"], measures: [] },
      { columns: ["id"], measures: [] },
      { columns: [], measures: ["revenue", "orders"] },
    ]);
  });

  it("compiles a derived formula with Core and names the referenced measures", () => {
    const next = edits();
    next[2]!.formula = "round(revenue / nullIfZero(orders), 2)";
    const result = validateMeasureEdits(contract, schema, "orders", next);
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(result.references[2]!.measures).toEqual(["orders", "revenue"]);
    if (result.ok)
      expect(result.contract.datasets[0]!.measures[2]).toMatchObject({
        kind: "derived",
        uses: [
          { alias: "orders", measure: "orders" },
          { alias: "revenue", measure: "revenue" },
        ],
      });
  });

  it("keeps hidden metadata and fixed filters while editing a label or aggregation", () => {
    const next = edits();
    next[0]!.label = "Total sales";
    next[0]!.type = "avg";
    const result = validateMeasureEdits(contract, schema, "orders", next);
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    if (result.ok)
      expect(result.contract.datasets[0]!.measures[0]).toMatchObject({
        aggregation: "avg",
        unit: "euros",
        currency: "EUR",
        sensitivity: "confidential",
        synonyms: ["sales"],
        examples: ["Annual revenue"],
        label: "Total sales",
      });
  });

  it.each(["sum", "count", "countDistinct", "avg", "min", "max"])(
    "accepts the supported %s type",
    (type) => {
      const next = edits();
      next[0]!.type = type;
      expect(validateMeasureEdits(contract, schema, "orders", next).ok).toBe(true);
    },
  );

  it("does not mutate the input contract on invalid or valid edits", () => {
    const before = JSON.stringify(contract);
    const next = edits();
    next[0]!.name = "newName";
    validateMeasureEdits(contract, schema, "orders", next);
    expect(JSON.stringify(contract)).toBe(before);
  });

  it("refuses deleting a measure still used by a formula", () => {
    const result = validateMeasureEdits(contract, schema, "orders", edits().slice(1));
    expect(result.ok).toBe(false);
    expect(
      result.issues.some((issue) => issue.message.includes('"revenue" is used by "average"')),
    ).toBe(true);
  });

  it("allows deleting the dependency after its dependent formula is also removed", () => {
    expect(validateMeasureEdits(contract, schema, "orders", [edits()[1]!]).ok).toBe(true);
  });

  it("refuses unknown and nonnumeric columns with the shared schema gates", () => {
    const unknown = edits();
    unknown[0]!.field = "passwords";
    expect(
      validateMeasureEdits(contract, schema, "orders", unknown).issues.some((issue) =>
        issue.message.includes("not a supported column"),
      ),
    ).toBe(true);
    const wrongType = edits();
    wrongType[0]!.field = "status";
    expect(
      validateMeasureEdits(contract, schema, "orders", wrongType).issues.some((issue) =>
        issue.message.includes("numeric"),
      ),
    ).toBe(true);
  });

  it.each(["revenue /", "SELECT amount FROM orders", "unknownFunction(revenue)"])(
    "reports a source-located Core parser error for %s",
    (formula) => {
      const next = edits();
      next[2]!.formula = formula;
      const result = validateMeasureEdits(contract, schema, "orders", next);
      expect(result.ok).toBe(false);
      expect(
        result.issues.some(
          (issue) => issue.path.endsWith(".expression") && issue.message.includes("character"),
        ),
      ).toBe(true);
    },
  );

  it("refuses parser-valid literal arithmetic that the deployment contract cannot carry", () => {
    const next = edits();
    next[2]!.formula = "revenue * 2";
    expect(validateMeasureEdits(contract, schema, "orders", next).ok).toBe(false);
  });

  it("refuses unknown measure references, duplicate names and self-reference", () => {
    const unknown = edits();
    unknown[2]!.formula = "unknownMeasure / orders";
    expect(validateMeasureEdits(contract, schema, "orders", unknown).ok).toBe(false);
    const duplicate = edits();
    duplicate[1]!.name = "revenue";
    expect(validateMeasureEdits(contract, schema, "orders", duplicate).ok).toBe(false);
    const cycle = edits();
    cycle[2]!.formula = "average + revenue";
    expect(validateMeasureEdits(contract, schema, "orders", cycle).ok).toBe(false);
  });

  it("refuses a foreign original measure and a repeated original binding", () => {
    const foreign = edits();
    foreign[0]!.originalName = "foreign";
    expect(validateMeasureEdits(contract, schema, "orders", foreign).ok).toBe(false);
    const duplicate = edits();
    duplicate[1]!.originalName = "revenue";
    expect(validateMeasureEdits(contract, schema, "orders", duplicate).ok).toBe(false);
  });

  it("adds a measure and converts a base measure to a portable derived measure", () => {
    const next = edits();
    next.push({
      ...next[0]!,
      originalName: undefined,
      name: "doubled",
      type: "derived",
      formula: "revenue + revenue",
    });
    const result = validateMeasureEdits(contract, schema, "orders", next);
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    if (result.ok) {
      const added = result.contract.datasets[0]!.measures[3]!;
      expect(added).toMatchObject({ name: "doubled", kind: "derived" });
      expect(added).not.toHaveProperty("aggregation");
      expect(added).not.toHaveProperty("field");
    }
  });
});

describe("datasets base aggregation parameters", () => {
  it.each(["stddev", "variance"])("accepts the sample %s aggregation", (type) => {
    const next = edits();
    next[0]!.type = type;
    expect(validateMeasureEdits(contract, schema, "orders", next).ok).toBe(true);
  });
  it.each(["argMin", "argMax"])("keeps both columns for %s", (type) => {
    const next = edits();
    next[0] = { ...next[0]!, type, argField: "id" };
    const result = validateMeasureEdits(contract, schema, "orders", next);
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    expect(result.references[0]?.columns).toEqual(["amount", "id"]);
    if (result.ok)
      expect(result.contract.datasets[0]?.measures[0]).toMatchObject({
        aggregation: type,
        field: "amount",
        argField: "id",
      });
  });
  it("requires a valid percentile level and preserves it across metadata edits", () => {
    const next = edits();
    next[0] = { ...next[0]!, type: "percentile", level: "0.95" };
    const first = validateMeasureEdits(contract, schema, "orders", next);
    expect(first.ok, JSON.stringify(first.issues)).toBe(true);
    if (!first.ok) return;
    const again = first.contract.datasets[0]!.measures.map(measureEditOf);
    again[0]!.label = "Latency p95";
    const second = validateMeasureEdits(first.contract, schema, "orders", again);
    expect(second.ok, JSON.stringify(second.issues)).toBe(true);
    if (second.ok)
      expect(second.contract.datasets[0]?.measures[0]).toMatchObject({
        aggregation: "percentile",
        level: 0.95,
        label: "Latency p95",
      });
    next[0]!.level = "1.2";
    expect(validateMeasureEdits(contract, schema, "orders", next).ok).toBe(false);
    next[0]!.level = "";
    expect(validateMeasureEdits(contract, schema, "orders", next).ok).toBe(false);
  });
  it("refuses an unavailable argMax selection column", () => {
    const next = edits();
    next[0] = { ...next[0]!, type: "argMax", argField: "missing" };
    expect(validateMeasureEdits(contract, schema, "orders", next).ok).toBe(false);
  });
});

describe("older client aggregation metadata", () => {
  it.each(["percentile", "argMax"])("preserves omitted existing %s parameters", (type) => {
    const input = edits();
    input[0] = { ...input[0]!, type, argField: "id", level: "0.95" };
    const saved = validateMeasureEdits(contract, schema, "orders", input);
    expect(saved.ok, JSON.stringify(saved.issues)).toBe(true);
    if (!saved.ok) return;
    const older = saved.contract.datasets[0]!.measures.map(measureEditOf);
    delete older[0]!.argField;
    delete older[0]!.level;
    older[0]!.label = "New label";
    const result = validateMeasureEdits(saved.contract, schema, "orders", older);
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    if (result.ok)
      expect(result.contract.datasets[0]!.measures[0]).toMatchObject(
        type === "argMax" ? { argField: "id" } : { level: 0.95 },
      );
  });
});

describe("draft access edits through the shared candidate preview", () => {
  const access = () => accessEditOf(contract.datasets[0]!);
  it("saves measure and policy changes in the same validated candidate", () => {
    const input = access();
    input.tenantRequired = true;
    input.tenantField = "id";
    input.endpoint!.tenantKind = "required";
    input.endpoint!.tenantColumn = "id";
    input.endpoint!.roles = ["Finance reader", "analyst"];
    input.endpoint!.scopes = ["orders:read"];
    input.endpoint!.maxLimit = "250";
    input.limits.maxResultSize = "100";
    const measures = edits();
    measures[0]!.label = "Sales";
    const result = validateMeasureEdits(contract, schema, "orders", measures, input);
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    if (result.ok)
      expect(result.contract.datasets[0]).toMatchObject({
        tenant: { kind: "required", field: "id" },
        endpoint: {
          tenant: { kind: "required", mode: "auto-inject", column: "id" },
          maxLimit: 250,
          access: {
            kind: "authenticated",
            roles: ["Finance reader", "analyst"],
            scopes: ["orders:read"],
          },
        },
        limits: { maxResultSize: 100 },
        measures: [{ label: "Sales" }, {}, {}],
      });
  });

  it.each(["0", "-1", "1.5", "1e3", "9007199254740992", " ", "NaN"])(
    "rejects invalid numeric input %s",
    (value) => {
      const input = access();
      input.limits.maxResultSize = value;
      const result = validateMeasureEdits(contract, schema, "orders", edits(), input);
      expect(result.ok).toBe(false);
      expect(result.issues[0]!.path).toContain("limits.maxResultSize");
    },
  );

  it("uses Core and schema gates for tenant consistency and column types", () => {
    const input = access();
    input.tenantRequired = true;
    input.tenantField = "id";
    expect(validateMeasureEdits(contract, schema, "orders", edits(), input).ok).toBe(false);
    input.endpoint!.tenantKind = "required";
    input.endpoint!.tenantColumn = "id";
    input.tenantField = "missing";
    expect(validateMeasureEdits(contract, schema, "orders", edits(), input).ok).toBe(false);
    input.tenantField = "id";
    input.endpoint!.tenantColumn = "";
    expect(validateMeasureEdits(contract, schema, "orders", edits(), input).ok).toBe(false);
  });

  it.each(["manual", "auto-inject"] as const)(
    "round-trips optional %s policies and hidden metadata",
    (mode) => {
      const original = JSON.parse(JSON.stringify(contract));
      Object.assign(original.datasets[0], {
        owner: "Finance",
        freshness: { maxAgeSeconds: 60 },
        limits: { maxResultSize: 10 },
      });
      original.datasets[0].endpoint.tenant = { kind: "optional", mode, column: "id" };
      original.datasets[0].endpoint.path = "/custom/orders";
      original.datasets[0].endpoint.cacheTtlMs = 500;
      const prepared = prepareAuthoredContract(original);
      const result = validateMeasureEdits(
        prepared.contract,
        schema,
        "orders",
        edits(),
        accessEditOf(prepared.contract.datasets[0]!),
      );
      expect(result.ok, JSON.stringify(result.issues)).toBe(true);
      if (result.ok)
        expect(prepareAuthoredContract(result.contract).identity).toBe(prepared.identity);
    },
  );

  it("clears optional limits and keeps absent endpoints absent", () => {
    const original = JSON.parse(JSON.stringify(contract));
    delete original.datasets[0].endpoint;
    original.datasets[0].limits = { maxResultSize: 10 };
    const prepared = prepareAuthoredContract(original).contract;
    const input = accessEditOf(prepared.datasets[0]!);
    input.limits.maxResultSize = "";
    const result = validateMeasureEdits(prepared, schema, "orders", edits(), input);
    expect(result.ok, JSON.stringify(result.issues)).toBe(true);
    if (result.ok) {
      expect(result.contract.datasets[0]).not.toHaveProperty("endpoint");
      expect(result.contract.datasets[0]!.limits?.maxResultSize).toBeUndefined();
    }
    input.endpoint = access().endpoint;
    expect(validateMeasureEdits(prepared, schema, "orders", edits(), input).ok).toBe(false);
  });

  it("refuses duplicate or empty claim entries without normalizing their meaning", () => {
    for (const claims of [["reader", "reader"], [""]]) {
      const input = access();
      input.endpoint!.roles = claims;
      expect(validateMeasureEdits(contract, schema, "orders", edits(), input).ok).toBe(false);
    }
  });

  it("keeps a nested or total measure's definition, and drops it when the type changes", () => {
    const upgraded = upgradeContract2To3(contract);
    const [orders] = upgraded.datasets;
    const nested = {
      kind: "nested",
      name: "topStatus",
      measure: "average",
      grain: ["status"],
      then: "max",
    };
    const total = {
      kind: "total",
      name: "allRevenue",
      measure: "revenue",
      keep: [],
      removeFilters: true,
    };
    const draft = {
      ...upgraded,
      datasets: [
        {
          ...orders!,
          dimensions: [
            {
              name: "status",
              type: "string",
              source: { kind: "column", column: "status" },
              filterable: true,
              groupable: true,
            },
          ],
          measures: [...orders!.measures, nested, total],
        },
      ],
    } as unknown as typeof upgraded;
    const rows = draft.datasets[0]!.measures.map(measureEditOf);
    const labelled = rows.map((row) => (row.name === "topStatus" ? { ...row, label: "Top" } : row));
    const kept = validateMeasureEdits(draft, schema, "orders", labelled);
    expect(kept.ok, JSON.stringify(kept.issues)).toBe(true);
    if (kept.ok)
      expect(kept.contract.datasets[0]!.measures.slice(-2)).toEqual([
        { ...nested, label: "Top" },
        total,
      ]);

    const retyped = rows.map((row) =>
      row.name === "topStatus"
        ? { ...row, type: "sum", field: "amount" }
        : row.name === "allRevenue"
          ? { ...row, type: "derived", formula: "revenue / orders" }
          : row,
    );
    const changed = validateMeasureEdits(draft, schema, "orders", retyped);
    expect(changed.ok, JSON.stringify(changed.issues)).toBe(true);

    const orphaned = validateMeasureEdits(
      draft,
      schema,
      "orders",
      rows.filter((row) => row.name !== "average"),
    );
    expect(orphaned.issues.map((issue) => issue.message).join()).toContain(
      '"average" is used by "topStatus"',
    );
  });
});
