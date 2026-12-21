import { describe, expect, it } from "vitest";
import { mergeableStateOf, protocolTypeOf, simpleAggregateOf } from "./field-type";

describe("ClickHouse type mapping", () => {
  it("names the function of mergeable stored states, and nothing else", () => {
    expect(mergeableStateOf("AggregateFunction(uniq, Nullable(UUID))")).toBe("uniq");
    expect(mergeableStateOf("AggregateFunction(sum, UInt64)")).toBe("sum");
    expect(mergeableStateOf("AggregateFunction(quantile(0.9), Float64)")).toBeNull();
    expect(mergeableStateOf("AggregateFunction(sequenceMatch, DateTime)")).toBeNull();
    expect(mergeableStateOf("SimpleAggregateFunction(sum, UInt64)")).toBeNull();
    expect(mergeableStateOf("UInt64")).toBeNull();
  });
  it("reads SimpleAggregateFunction columns as their stored type", () => {
    expect(simpleAggregateOf("SimpleAggregateFunction(sum, UInt64)")).toEqual({
      fn: "sum",
      type: "UInt64",
    });
    expect(protocolTypeOf("SimpleAggregateFunction(sum, UInt64)")).toBe("number");
    expect(protocolTypeOf("SimpleAggregateFunction(max, Nullable(DateTime))")).toBe("timestamp");
    expect(protocolTypeOf("SimpleAggregateFunction(anyLast, LowCardinality(String))")).toBe(
      "string",
    );
  });
  it("still refuses opaque aggregate states and semi-structured types", () => {
    for (const type of [
      "AggregateFunction(uniq, Nullable(UUID))",
      "Tuple(type LowCardinality(String), os LowCardinality(String))",
      "Map(String, String)",
      "Array(LowCardinality(String))",
      "SimpleAggregateFunction(groupArrayArray, Array(String))",
    ])
      expect(protocolTypeOf(type)).toBeNull();
  });
});
