import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { describe, expect, it } from "vitest";
import { staticGates } from "./checks/gates";
import { saveAsMeasureInput, saveAsMeasureSchema, type SaveAsMeasure } from "./save-as-measure";
import { EMPTY_CONTRACT, applyTool } from "./tools/tools";

const column = (name: string, type: string) => ({ name, type, comment: "", supported: true });
const schema: DiscoveredSchema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "orders",
      comment: "",
      supported: true,
      columns: [
        column("order_id", "UInt64"),
        column("plan", "LowCardinality(String)"),
        column("status", "LowCardinality(String)"),
        column("amount", "Decimal(18, 2)"),
        column("created_at", "DateTime"),
      ],
    },
  ],
};
const copy = (name: string) => ({ label: name, description: `The ${name}.` });

function draft(): ProtocolDeploymentContractAnyVersion {
  const outcome = applyTool(
    "upsert_dataset",
    {
      name: "orders",
      table: "orders",
      description: "Every order.",
      time_dimension: "createdAt",
      dimensions: [
        { name: "plan", column: "plan", ...copy("plan"), filterable: true, groupable: true },
        { name: "status", column: "status", ...copy("status"), filterable: true, groupable: true },
        {
          name: "createdAt",
          column: "created_at",
          ...copy("order date"),
          filterable: true,
          groupable: true,
        },
      ],
      measures: [
        {
          name: "revenue",
          aggregation: "sum",
          column: "amount",
          ...copy("revenue"),
          synonyms: [],
          format: "currency",
          currency: "EUR",
        },
        {
          name: "orders",
          aggregation: "count",
          column: "order_id",
          ...copy("orders"),
          synonyms: [],
        },
      ],
      filters: [],
    },
    EMPTY_CONTRACT,
    schema,
  );
  expect(outcome.isError).toBe(false);
  // Completed orders only, a measure's own filter the saved copy keeps.
  const completed = applyTool(
    "upsert_measure",
    {
      dataset: "orders",
      name: "completed_revenue",
      aggregation: "sum",
      column: "amount",
      filters: [{ field: "status", operator: "eq", value: "complete" }],
      ...copy("completed revenue"),
      synonyms: [],
    },
    outcome.contract,
    schema,
  );
  expect(completed.isError).toBe(false);
  return completed.contract;
}

const eq = (field: string, value: string) => ({
  kind: "comparison" as const,
  operator: "eq" as const,
  left: { kind: "reference" as const, name: field },
  right: { kind: "literal" as const, value },
});

/** Saves the request into the draft as the route does, returning the measure or the refusal. */
function save(request: SaveAsMeasure) {
  const contract = draft();
  const input = saveAsMeasureInput(contract, saveAsMeasureSchema.parse(request));
  if (typeof input === "string") return input;
  const outcome = applyTool("upsert_measure", input, contract, schema);
  expect(outcome.content).not.toContain('"error"');
  expect(
    staticGates(outcome.contract, schema)
      .slice(0, 2)
      .every((gate) => gate.ok),
  ).toBe(true);
  return outcome.contract.datasets[0]!.measures.find((item) => item.name === request.name);
}

const request = (from: SaveAsMeasure["from"], name = "saved"): SaveAsMeasure => ({
  dataset: "orders",
  name,
  label: "Saved",
  description: "Saved from a tile.",
  from,
});

describe("Save as a measure", () => {
  it("saves a measure's own filter as a copy of the measure with those conditions", () => {
    expect(
      save(
        request({ kind: "filter", measure: "revenue", where: [eq("plan", "pro")] }, "pro_revenue"),
      ),
    ).toMatchObject({
      name: "pro_revenue",
      aggregation: "sum",
      field: "amount",
      format: "currency",
      currency: "EUR",
      filters: [eq("plan", "pro")],
    });
  });

  it("keeps the filters the measure already had", () => {
    const saved = save(
      request({ kind: "filter", measure: "completed_revenue", where: [eq("plan", "pro")] }),
    );
    expect(saved).toMatchObject({ filters: [eq("status", "complete"), eq("plan", "pro")] });
  });

  it("saves a list condition as the list it holds", () => {
    const where = [
      {
        kind: "comparison" as const,
        operator: "in" as const,
        left: { kind: "reference" as const, name: "plan" },
        right: {
          kind: "literal" as const,
          value: {
            $hypequery: { type: "array" as const, version: 1 as const, values: ["pro", "team"] },
          },
        },
      },
    ];
    expect(save(request({ kind: "filter", measure: "revenue", where }))).toMatchObject({
      filters: where,
    });
  });

  it("saves a ratio as a derived measure that divides by zero as no value", () => {
    const saved = save(
      request(
        { kind: "formula", formula: { op: "divide", args: ["revenue", "orders"] } },
        "revenue_per_order",
      ),
    );
    expect(saved).toMatchObject({
      kind: "derived",
      uses: [
        { alias: "orders", measure: "orders" },
        { alias: "revenue", measure: "revenue" },
      ],
    });
  });

  it("refuses what a measure can't be, saying why", () => {
    const contract = draft();
    const refuse = (body: SaveAsMeasure) => saveAsMeasureInput(contract, body);
    expect(
      refuse(
        request({ kind: "filter", measure: "revenue", where: [eq("plan", "pro")] }, "revenue"),
      ),
    ).toMatch(/already has a field named "revenue"/);
    expect(
      refuse(
        request({ kind: "formula", formula: { op: "divide", args: ["revenue", "pro_revenue"] } }),
      ),
    ).toMatch(/Save "pro_revenue" as a measure first/);
    expect(
      refuse(
        request({ kind: "filter", measure: "revenue", where: [eq("customer.channel", "web")] }),
      ),
    ).toMatch(/related dataset/);
    expect(
      refuse({
        ...request({ kind: "filter", measure: "revenue", where: [eq("plan", "pro")] }),
        dataset: "users",
      }),
    ).toMatch(/no dataset "users"/);
    for (const formula of [
      { op: "add", args: ["revenue", { op: "round" }] },
      { op: "toString", args: ["revenue", "revenue"] },
    ])
      expect(refuse(request({ kind: "formula", formula }))).toMatch(
        /The formula can't be read|can't be saved as a measure/,
      );
  });
});
