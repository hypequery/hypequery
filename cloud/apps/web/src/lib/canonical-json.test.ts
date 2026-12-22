import { describe, expect, it } from "vitest";
import { canonicalJson, sortKeysDeep } from "./canonical-json";

describe("canonical JSON", () => {
  it("ignores key order and undefined keys", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { f: 1, e: 0 }], c: undefined } })).toBe(
      canonicalJson({ a: { d: [2, { e: 0, f: 1 }] }, b: 1 }),
    );
    expect(JSON.stringify(sortKeysDeep({ b: 1, a: { d: 2, c: 3 } }))).toBe(
      '{"a":{"c":3,"d":2},"b":1}',
    );
  });
  it("keeps undefined apart from null when comparing", () => {
    expect(canonicalJson([undefined])).not.toBe(canonicalJson([null]));
    expect(canonicalJson(undefined)).toBe("undefined");
    expect(JSON.stringify(sortKeysDeep([undefined]))).toBe("[null]");
  });
});
