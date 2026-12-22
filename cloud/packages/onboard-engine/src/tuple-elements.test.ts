import { describe, expect, it } from "vitest";
import {
  findTupleElement,
  isTupleElementField,
  tupleElementColumns,
  tupleElementOfSource,
  tupleElementSource,
  tupleElementsOf,
} from "./tuple-elements";

const pickup = {
  name: "pickup",
  type: "Tuple(city LowCardinality(String), lat Float64, seen_at DateTime64(3, 'UTC'), is_airport Bool)",
};

describe("tupleElementsOf", () => {
  it("lists the scalar elements of a named tuple with their protocol types", () => {
    expect(tupleElementsOf(pickup).map(({ field, type }) => [field, type])).toEqual([
      ["pickup.city", "string"],
      ["pickup.lat", "number"],
      ["pickup.seen_at", "timestamp"],
      ["pickup.is_airport", "boolean"],
    ]);
  });

  it("reads through Nullable and leaves out elements it can't map or name", () => {
    expect(
      tupleElementsOf({
        name: "geo",
        type: "Nullable(Tuple(cells Array(UInt64), `odd name` String, ok Bool))",
      }).map((element) => element.field),
    ).toEqual(["geo.ok"]);
  });

  it("keeps splitting elements after a literal with an escaped quote", () => {
    expect(
      tupleElementsOf({
        name: "trip",
        type: "Tuple(status Enum8('can\\'t' = 1, 'ok' = 2), lat Float64)",
      }).map((element) => element.field),
    ).toEqual(["trip.status", "trip.lat"]);
  });

  it("ignores unnamed tuples, other types and unsafe column names", () => {
    expect(tupleElementsOf({ name: "route", type: "Tuple(Float64, Float64)" })).toEqual([]);
    expect(tupleElementsOf({ name: "at", type: "Tuple(DateTime64(3, 'UTC'), String)" })).toEqual(
      [],
    );
    expect(tupleElementsOf({ name: "attrs", type: "Map(String, UInt64)" })).toEqual([]);
    expect(tupleElementsOf({ name: "pick up", type: pickup.type })).toEqual([]);
  });
});

describe("tuple-element sources", () => {
  it("builds and recognises exactly one SQL shape per element", () => {
    const source = tupleElementSource("pickup.city", "string");
    expect(source).toEqual({
      kind: "sql-expression",
      dialect: "clickhouse",
      sql: "tupleElement(pickup, 'city')",
      output: { kind: "string" },
      dependencies: ["pickup"],
    });
    expect(tupleElementOfSource(source, "string")).toBe("pickup.city");
    // A timestamp element is a string on the wire.
    expect(tupleElementSource("pickup.seen_at", "timestamp").output).toEqual({ kind: "string" });
    // Key order doesn't matter: stored contracts come back from JSONB reordered.
    const { dependencies, ...rest } = source;
    expect(tupleElementOfSource({ dependencies, ...rest }, "string")).toBe("pickup.city");
  });

  it("recognises nothing else", () => {
    const source = tupleElementSource("pickup.city", "string");
    expect(tupleElementOfSource(source, "number")).toBeNull();
    expect(
      tupleElementOfSource({ ...source, sql: "tupleElement(pickup, 'city') || ''" }, "string"),
    ).toBeNull();
    expect(tupleElementOfSource({ ...source, dependencies: [] }, "string")).toBeNull();
    expect(
      tupleElementOfSource({ kind: "column", column: "pickup" } as never, "string"),
    ).toBeNull();
  });

  it("only takes column.element fields", () => {
    expect(isTupleElementField("pickup.city")).toBe(true);
    expect(isTupleElementField("pickup")).toBe(false);
    expect(isTupleElementField("a.b.c")).toBe(false);
    expect(() => tupleElementSource("a.b.c", "string")).toThrow();
  });
});

describe("tuple elements as columns", () => {
  it("finds elements and lists them as supported column.element columns", () => {
    const columns = [{ name: "id", type: "UInt64" }, pickup];
    expect(findTupleElement(columns, "pickup.lat")?.type).toBe("number");
    expect(findTupleElement(columns, "pickup.zone")).toBeUndefined();
    expect(findTupleElement(columns, "id")).toBeUndefined();
    expect(tupleElementColumns(columns)[0]).toEqual({
      name: "pickup.city",
      type: "LowCardinality(String)",
      comment: "",
      supported: true,
    });
  });
});
