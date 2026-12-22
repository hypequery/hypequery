import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { defineBearerToken } from "./bearer-token";

describe("bearer token kinds", () => {
  const kind = defineBearerToken({
    marker: "hqxx_v1_",
    hashDomain: "hypequery:example:v1\0",
    name: "Example token",
  });

  it("issues marker + base64url(32 bytes), a domain-separated digest and a display prefix", () => {
    const issued = kind.issue(new Uint8Array(32).fill(7));
    expect(issued.token).toBe("hqxx_v1_BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc");
    expect(issued.hash).toBe(
      createHash("sha256").update("hypequery:example:v1\0").update(issued.token).digest("hex"),
    );
    expect(issued.hash).not.toBe(createHash("sha256").update(issued.token).digest("hex"));
    expect(issued.displayPrefix).toBe("hqxx_v1_BwcHBwcH…");
    expect(kind.hash(issued.token)).toBe(issued.hash);
  });

  it("recognises only its own exact shape", () => {
    const { token } = kind.issue();
    expect(kind.is(token)).toBe(true);
    expect(kind.is(`${token}x`)).toBe(false);
    expect(kind.is(token.slice(0, -1))).toBe(false);
    expect(kind.is(`hqyy_v1_${token.slice(8)}`)).toBe(false);
    expect(kind.issue().token).not.toBe(token);
  });

  it("refuses short entropy, an unsafe marker and an unterminated domain", () => {
    expect(() => kind.issue(new Uint8Array(16))).toThrow("Example token entropy must be 32 bytes.");
    expect(() => defineBearerToken({ marker: "hq.*", hashDomain: "d\0", name: "Bad" })).toThrow();
    expect(() =>
      defineBearerToken({ marker: "hqxx_v1_", hashDomain: "hypequery:example:v1", name: "Bad" }),
    ).toThrow();
  });
});
