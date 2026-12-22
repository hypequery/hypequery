import { describe, expect, it } from "vitest";
import { auditActionLabel, isAuditAction, sanitizeAuditMetadata } from "./events";

describe("audit metadata", () => {
  it("keeps flat, non-secret facts", () => {
    expect(
      sanitizeAuditMetadata({
        version: 3,
        label: "CI",
        live: true,
        previousRevision: null,
        scopes: ["deploy:submit", 2],
      }),
    ).toEqual({
      version: 3,
      label: "CI",
      live: true,
      previousRevision: null,
      scopes: ["deploy:submit", 2],
    });
  });

  it("drops anything that could carry key material", () => {
    const sanitized = sanitizeAuditMetadata({
      token: "hqgw_v1_secret",
      hashedToken: "abc",
      secret: "x",
      clientSecret: "y",
      password: "z",
      authorization: "Bearer t",
      privateKey: "k",
      accessToken: "hqmcp_x",
      tokenPrefix: "hqgw_v1_abcd",
      label: "kept",
    });
    // The displayed prefix is public; everything token-like beside it goes.
    expect(sanitized).toEqual({ label: "kept", tokenPrefix: "hqgw_v1_abcd" });
    expect(JSON.stringify(sanitized)).not.toContain("secret");
  });

  it("drops nested objects, functions, non-finite numbers and odd keys", () => {
    expect(
      sanitizeAuditMetadata({
        credential: { hashedToken: "abc" },
        callback: () => 1,
        ratio: Number.NaN,
        "weird key": "x",
        __proto__: "y",
        list: [{ nested: true }, "ok"],
      }),
    ).toEqual({ list: ["ok"] });
  });

  it("clips long strings and lists and caps the key count", () => {
    const sanitized = sanitizeAuditMetadata({
      note: "a".repeat(500),
      many: Array.from({ length: 100 }, (_, index) => index),
      ...Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`k${index}`, index])),
    });
    expect((sanitized.note as string).length).toBe(200);
    expect((sanitized.many as number[]).length).toBe(32);
    expect(Object.keys(sanitized)).toHaveLength(24);
  });

  // Review round two: how the member acted must survive the key cap, and a
  // clip must not leave half a character behind.
  it("keeps via and the credential id whatever else is cut by the key cap", () => {
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`key${i}`, i]));
    const sanitized = sanitizeAuditMetadata({ ...many, credentialId: "cred-1", via: "connector" });
    expect(Object.keys(sanitized)).toHaveLength(24);
    expect(sanitized).toMatchObject({ via: "connector", credentialId: "cred-1" });
  });

  it("clips on a whole character", () => {
    const clipped = sanitizeAuditMetadata({ note: `${"a".repeat(198)}😀😀` }).note as string;
    // No lone surrogate: every UTF-16 high surrogate is followed by its low half.
    expect(clipped).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
    expect([...clipped].length).toBeLessThanOrEqual(200);
  });

  it("returns an empty object without input", () => {
    expect(sanitizeAuditMetadata(undefined)).toEqual({});
  });
});

describe("audit actions", () => {
  it("knows its vocabulary, including billing", () => {
    expect(isAuditAction("release.published")).toBe(true);
    expect(isAuditAction("billing.plan_changed")).toBe(true);
    expect(isAuditAction("release.deleted")).toBe(false);
    expect(auditActionLabel("member.role_changed")).toBe("Changed a member's role");
    expect(auditActionLabel("future.thing")).toBe("future.thing");
  });
});
