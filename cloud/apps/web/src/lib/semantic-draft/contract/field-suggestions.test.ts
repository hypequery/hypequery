import { PROTOCOL_IDENTIFIER_LIMITS } from "@hypequery/protocol";
import {
  createDatasetClient,
  createInMemoryBackend,
  rehydrateProtocolDeploymentContract,
} from "@hypequery/datasets";
import { describe, expect, it } from "vitest";
import type { DiscoveredColumn, DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { measureEditOf } from "./measure-input";
import { dimensionEditOf, type DimensionEdit } from "./dimension-input";
import { tupleElementColumns } from "@hypequery/onboard-engine/tuple-elements";
import { validateMeasureEdits } from "../edits/measure-edit";
import { suggestDatasetFields, MAX_FIELD_SUGGESTIONS } from "./field-suggestions";
import { prepareAuthoredContract } from "@/lib/contracts";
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
      dimensions: [],
      measures: [{ name: "count", aggregation: "count", field: "id", filters: [] }],
      filters: [],
      relationships: [],
    },
  ],
}).contract;
const dataset = contract.datasets[0]!;
const column = (name: string, type: string, supported = true): DiscoveredColumn => ({
  name,
  type,
  supported,
  comment: "",
});
const columns = [
  column("id", "UInt64"),
  column("amount", "Nullable(Float64)"),
  column("customer_id", "UUID"),
  column("state", "LowCardinality(String)"),
  column("created_at", "DateTime64(3)"),
  column("active", "Bool"),
  column("message", "String"),
  column("country", "FixedString(2)"),
  column("long_text", "FixedString(256)"),
  column("tags", "Array(String)", false),
];
const measures = () => dataset.measures.map(measureEditOf);
const dimensions = () => dataset.dimensions.map(dimensionEditOf);
describe("field suggestions from discovered columns", () => {
  it("proposes sums, identifier counts, categorical and time dimensions without assuming unbounded String cardinality", () => {
    const suggestions = suggestDatasetFields(dataset, columns, measures(), dimensions());
    expect(suggestions.map((item) => [item.kind, item.column])).toEqual([
      ["measure", "amount"],
      ["measure", "customer_id"],
      ["dimension", "state"],
      ["dimension", "created_at"],
      ["dimension", "active"],
      ["dimension", "country"],
    ]);
    expect(suggestions.find((item) => item.column === "customer_id")!.edit.type).toBe(
      "countDistinct",
    );
    expect(suggestions.find((item) => item.column === "created_at")!.edit.type).toBe("timestamp");
  });
  it("skips columns already used by applied measure/dimension buffers and never mutates them", () => {
    const suggestions = suggestDatasetFields(dataset, columns, measures(), dimensions());
    const measure = suggestions.find((item) => item.kind === "measure")!,
      dimension = suggestions.find((item) => item.kind === "dimension")!;
    if (measure.kind !== "measure" || dimension.kind !== "dimension")
      throw new Error("Missing suggestions");
    const edits = [...measures(), measure.edit],
      dims = [dimension.edit],
      before = JSON.stringify([dataset, edits, dims, columns]);
    const next = suggestDatasetFields(dataset, columns, edits, dims);
    expect(
      next.some((item) => item.column === measure.column || item.column === dimension.column),
    ).toBe(false);
    expect(JSON.stringify([dataset, edits, dims, columns])).toBe(before);
  });
  it("bounds suggestions, deduplicates columns and refuses unsafe identifiers", () => {
    const many = Array.from({ length: 60 }, (_, i) => column(`amount_${i}`, "Float64"));
    const suggestions = suggestDatasetFields(
      dataset,
      [...many, many[0]!, column("bad;sql", "Float64")],
      measures(),
      [],
    );
    expect(suggestions).toHaveLength(MAX_FIELD_SUGGESTIONS);
    expect(new Set(suggestions.map((item) => item.id)).size).toBe(MAX_FIELD_SUGGESTIONS);
  });
  it("uses stable collision-free names within protocol length limits", () => {
    const edits = [...measures(), { ...measures()[0]!, name: "sum_amount", field: "another" }];
    const suggestion = suggestDatasetFields(dataset, [column("amount", "Float64")], edits, [])[0]!;
    expect(suggestion.edit.name).toBe("sum_amount_2");
    const long = suggestDatasetFields(
      dataset,
      [column("a".repeat(128), "Float64")],
      measures(),
      [],
    )[0]!;
    expect(long.edit.name.length).toBeLessThanOrEqual(PROTOCOL_IDENTIFIER_LIMITS.maxSegmentBytes);
    expect(
      suggestDatasetFields(dataset, [column("a".repeat(129), "Float64")], measures(), []),
    ).toEqual([]);
  });
  it("handles nullable categorical/enum wrappers and never sets a time key", () => {
    const suggestions = suggestDatasetFields(
      dataset,
      [
        column("state", "Nullable(Enum8('paid'=1))"),
        column("created", "Nullable(DateTime)"),
        column("label", "Nullable(LowCardinality(String))"),
      ],
      measures(),
      [],
    );
    expect(suggestions).toHaveLength(3);
    expect(dataset.timeField).toBeUndefined();
  });
  it("validates and executes every accepted proposal through the existing dataset model", async () => {
    const schema: DiscoveredSchema = {
      database: "analytics",
      truncated: false,
      tables: [{ name: "orders", supported: true, comment: "", columns }],
    };
    const suggestions = suggestDatasetFields(dataset, columns, measures(), []);
    for (const suggestion of suggestions) {
      const result = validateMeasureEdits(
        contract,
        schema,
        "orders",
        suggestion.kind === "measure" ? [...measures(), suggestion.edit] : measures(),
        undefined,
        suggestion.kind === "dimension" ? [suggestion.edit] : [],
      );
      expect(result.ok, `${suggestion.column}: ${JSON.stringify(result.issues)}`).toBe(true);
      if (!result.ok) continue;
      const model = rehydrateProtocolDeploymentContract(
        prepareAuthoredContract(result.contract).contract,
      ).orders!;
      const client = createDatasetClient({
        backend: createInMemoryBackend({
          orders: [
            {
              id: 1,
              amount: 12,
              customer_id: "a",
              state: "paid",
              created_at: "2026-10-17T00:00:00Z",
              active: true,
              country: "GB",
            },
          ],
        }),
      });
      const response = await client.execute(model, {
        dimensions: suggestion.kind === "dimension" ? [suggestion.edit.name] : [],
        measures: suggestion.kind === "measure" ? [suggestion.edit.name] : ["count"],
      });
      expect(response.data).toHaveLength(1);
    }
  });
  it("suggests categorical, time and boolean tuple elements as dimensions, never measures", () => {
    const pickup = column(
      "pickup",
      "Tuple(city LowCardinality(String), lat Float64, seen_at DateTime, is_airport Bool, note String)",
      false,
    );
    const elements = tupleElementColumns([pickup]);
    const suggestions = suggestDatasetFields(
      dataset,
      [...columns, pickup, ...elements],
      measures(),
      [],
    );
    const fromTuple = suggestions.filter((suggestion) => suggestion.column.startsWith("pickup"));
    expect(
      fromTuple.map(({ kind, column, edit }) => [kind, column, edit.name, edit.label]),
    ).toEqual([
      ["dimension", "pickup.city", "pickup_city", "Pickup city"],
      ["dimension", "pickup.seen_at", "pickup_seen_at", "Pickup seen at"],
      ["dimension", "pickup.is_airport", "pickup_is_airport", "Pickup is airport"],
    ]);
    // Accepted, each one validates against the schema; modelled, it isn't suggested again.
    const schema: DiscoveredSchema = {
      database: "analytics",
      truncated: false,
      tables: [{ name: "orders", supported: true, comment: "", columns: [...columns, pickup] }],
    };
    for (const suggestion of fromTuple) {
      const result = validateMeasureEdits(contract, schema, "orders", measures(), undefined, [
        suggestion.edit as DimensionEdit,
      ]);
      expect(result.ok, `${suggestion.column}: ${JSON.stringify(result.issues)}`).toBe(true);
    }
    const modelled = suggestDatasetFields(dataset, [...columns, pickup, ...elements], measures(), [
      fromTuple[0]!.edit as DimensionEdit,
    ]);
    expect(modelled.some((suggestion) => suggestion.column === "pickup.city")).toBe(false);
  });
});
