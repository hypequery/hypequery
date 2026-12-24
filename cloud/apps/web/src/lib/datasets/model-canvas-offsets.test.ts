import { describe, expect, it } from "vitest";
import { parseNodeOffsets } from "./model-canvas-offsets";

describe("parseNodeOffsets", () => {
  it("reads stored table positions", () => {
    expect(parseNodeOffsets('{"orders":{"x":10,"y":-4}}')).toEqual({ orders: { x: 10, y: -4 } });
  });

  it("treats missing, malformed or wrongly shaped values as no offsets", () => {
    for (const text of [null, "", "not json", "null", "[1]", "3"]) {
      expect(parseNodeOffsets(text)).toEqual({});
    }
  });

  it("drops entries without finite coordinates", () => {
    expect(
      parseNodeOffsets('{"a":{"x":1,"y":2},"b":null,"c":{"x":"1","y":2},"d":{"x":1}}'),
    ).toEqual({ a: { x: 1, y: 2 } });
  });
});
