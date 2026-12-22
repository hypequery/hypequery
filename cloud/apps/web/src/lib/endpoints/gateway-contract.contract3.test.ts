import type { ProtocolDatasetQuery, ProtocolSchema } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import {
  CONTRACT_V2_FIXTURE,
  CONTRACT_V3_FIXTURE,
} from "@/lib/datasets/contract-versions.fixtures";
import { FORWARDED_QUERY_FIELDS } from "@/lib/gateway/request-fields";
import { createCloudGatewayRegistry } from "./gateway-contract";
import { createHostedEndpoints } from "./hosted-endpoints";
import { DOCUMENTED_QUERY_FIELDS, QUERY_FIELD_DOCS, datasetQueryFields } from "./query-fields";

const target = { project: "acme", environment: "production" } as const;
const inputOf = (deployment: typeof CONTRACT_V2_FIXTURE | typeof CONTRACT_V3_FIXTURE) => {
  const [orders] = createCloudGatewayRegistry({
    target,
    deployment,
    executionAvailable: true,
  }).endpoints;
  const schema = orders!.inputSchema;
  if (schema.kind !== "object") throw new Error("Expected an object schema.");
  return { endpoint: orders!, properties: schema.properties as Record<string, ProtocolSchema> };
};

describe("the query fields a release accepts", () => {
  it("documents every field of Core's dataset query", () => {
    const fields: (keyof ProtocolDatasetQuery)[] = [
      "kind",
      "dataset",
      "dimensions",
      "measures",
      "filters",
      "segments",
      "having",
      "calculations",
      "limitBy",
      "other",
      "orderBy",
      "limit",
      "offset",
      "by",
      "timeKey",
      "timezone",
      "fill",
      "includeMeta",
    ];
    expect(Object.keys(QUERY_FIELD_DOCS).sort()).toEqual([...fields].sort());
  });

  it("documents exactly the fields REST forwards", () => {
    expect(DOCUMENTED_QUERY_FIELDS).toEqual(FORWARDED_QUERY_FIELDS);
  });

  it("says unknown body keys are refused, and which are ignored", () => {
    for (const deployment of [CONTRACT_V2_FIXTURE, CONTRACT_V3_FIXTURE]) {
      const schema = inputOf(deployment).endpoint.inputSchema;
      expect(schema).toMatchObject({ unknownProperties: "reject" });
      expect(schema.description).toMatch(
        /Any other key is refused by name, except tenantId and token, which are ignored/,
      );
    }
  });

  it("offers the same query fields on contract 2 and contract 3, bar contract 3 dataset features", () => {
    const v2 = Object.keys(inputOf(CONTRACT_V2_FIXTURE).properties).sort();
    const v3 = Object.keys(inputOf(CONTRACT_V3_FIXTURE).properties).sort();
    expect(v2).toEqual(
      [
        "by",
        "calculations",
        "dimensions",
        "fill",
        "filters",
        "having",
        "includeMeta",
        "limit",
        "limitBy",
        "measures",
        "offset",
        "orderBy",
        "other",
        "timezone",
      ].sort(),
    );
    // Segments and alternate time keys are what make the dataset contract 3.
    expect(v3).toEqual([...v2, "segments", "timeKey"].sort());
    expect(
      datasetQueryFields(CONTRACT_V3_FIXTURE.datasets[0]!)
        .filter((field) => field.contract3)
        .map((field) => field.name)
        .sort(),
    ).toEqual(["segments", "timeKey"]);
    expect(datasetQueryFields(CONTRACT_V2_FIXTURE.datasets[0]!).some((f) => f.contract3)).toBe(
      false,
    );
  });

  it("describes segments, time keys and grains on a contract 3 release", () => {
    const { properties, endpoint } = inputOf(CONTRACT_V3_FIXTURE);
    expect(properties.segments).toMatchObject({
      kind: "array",
      items: { kind: "enum", values: ["enterprise"] },
      description: expect.stringContaining("contract 3 dataset feature"),
    });
    expect(properties.timeKey).toMatchObject({
      kind: "enum",
      values: ["createdAt", "shippedAt"],
      description: expect.stringContaining("Defaults to createdAt"),
    });
    expect(properties.by).toMatchObject({
      values: ["minute", "hour", "day", "week", "month", "quarter", "year"],
    });
    expect(properties.measures?.description).toMatch(
      /revenue7d, revenueRunningTotal, revenueMtd, revenuePriorYear, customers30d are window or shift measures/,
    );
    expect(endpoint.description).toBe(
      "Select from 6 dimensions, 8 measures, and 2 filters declared by this dataset, with 1 segment.",
    );
  });

  it("reads the filter allow-list on both versions, in both filter forms", () => {
    for (const deployment of [CONTRACT_V2_FIXTURE, CONTRACT_V3_FIXTURE]) {
      const filters = inputOf(deployment).properties.filters;
      expect(filters?.kind).toBe("array");
      const items = filters?.kind === "array" ? filters.items : undefined;
      const variants = items?.kind === "union" ? items.variants : [];
      const shapes = variants.map((variant) => {
        if (variant.kind !== "object") return variant.kind;
        const props = variant.properties as Record<string, ProtocolSchema>;
        const field = props.field;
        const kind = props.kind;
        if (field?.kind === "literal") {
          const operator = props.operator;
          return `${String(field.value)}:${operator?.kind === "literal" ? String(operator.value) : "comparison"}`;
        }
        return kind?.kind === "literal" ? `expression:${String(kind.value)}` : "object";
      });
      expect(shapes).toEqual([
        "status:comparison",
        "createdAt:comparison",
        // A time key that takes gte and lt also takes a relative range.
        "createdAt:inDateRange",
        "expression:comparison",
        "expression:logical",
      ]);
    }
  });

  it("documents calculations, limitBy and other on either version", () => {
    for (const deployment of [CONTRACT_V2_FIXTURE, CONTRACT_V3_FIXTURE]) {
      const { properties } = inputOf(deployment);
      const items =
        properties.calculations?.kind === "array" ? properties.calculations.items : null;
      // filter, shift, window, formula, compare, rank, share, total and nested.
      expect(items?.kind === "union" ? items.variants.length : 0).toBe(9);
      expect(properties.limitBy).toMatchObject({ kind: "object", required: ["n", "by"] });
      expect(properties.other).toMatchObject({
        kind: "object",
        required: ["dimension", "n", "measure"],
      });
      expect(properties.fill).toMatchObject({ kind: "boolean" });
    }
  });

  it("lists each release's datasets in the hosted endpoints", () => {
    for (const deployment of [CONTRACT_V2_FIXTURE, CONTRACT_V3_FIXTURE]) {
      const hosted = createHostedEndpoints({
        origin: "https://cloud.example",
        endpointSlug: "acme",
        target,
        deployment,
        appOrigin: "https://app.example",
      });
      expect(hosted.active).toBe(true);
      expect(hosted.rest.datasets.map((dataset) => dataset.name)).toEqual(["orders"]);
    }
  });

  it("documents a dataset without a time key, with no time-based calculations", () => {
    const untimed = Object.fromEntries(
      Object.entries(CONTRACT_V2_FIXTURE.datasets[0]!).filter(
        ([key]) => key !== "timeField" && key !== "events" && key !== "defaults",
      ),
    );
    const [orders] = createCloudGatewayRegistry({
      target,
      deployment: { ...CONTRACT_V2_FIXTURE, datasets: [untimed] } as never,
      executionAvailable: true,
    }).endpoints;
    const schema = orders!.inputSchema;
    const properties = (schema.kind === "object" ? schema.properties : {}) as Record<
      string,
      ProtocolSchema
    >;
    expect(properties).not.toHaveProperty("by");
    expect(properties).not.toHaveProperty("fill");
    const items = properties.calculations?.kind === "array" ? properties.calculations.items : null;
    const kinds = (items?.kind === "union" ? items.variants : []).map((variant) =>
      variant.kind === "object"
        ? Object.keys(variant.properties).find((key) => key !== "name")
        : null,
    );
    expect(kinds).toEqual(["filter", "formula", "rank", "share", "total", "nested"]);
  });
});
