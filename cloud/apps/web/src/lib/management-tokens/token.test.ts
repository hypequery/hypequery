import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  capabilityCapFor,
  effectiveCapabilities,
  hashManagementToken,
  isManagementToken,
  issueManagementToken,
  looksLikeManagementToken,
} from "./token";

describe("management tokens", () => {
  // Stored digests depend on these exact bytes: a change here orphans every token.
  it("keeps its token format, display prefix and stored digest (known answer)", () => {
    const issued = issueManagementToken(new Uint8Array(32).fill(7));

    expect(issued.token).toBe("hqmt_v1_BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc");
    expect(issued.tokenPrefix).toBe("hqmt_v1_BwcHBwcH…");
    expect(issued.hashedToken).toBe(
      "222c6d5dc2e72d23dfd60c5db27155d56de601f56f64455e7548170f788d3b99",
    );
    expect(hashManagementToken(issued.token)).toBe(
      createHash("sha256")
        .update("hypequery:management-token:v1\0")
        .update(issued.token)
        .digest("hex"),
    );
  });

  it("issues hqmt_v1_ tokens with a display prefix and a domain-separated digest", () => {
    const issued = issueManagementToken(new Uint8Array(32).fill(7));

    expect(issued.token).toMatch(/^hqmt_v1_[A-Za-z0-9_-]{43}$/);
    expect(isManagementToken(issued.token)).toBe(true);
    expect(issued.tokenPrefix).toBe(`${issued.token.slice(0, 16)}…`);
    expect(issued.hashedToken).toBe(hashManagementToken(issued.token));
    expect(issued.hashedToken).toMatch(/^[0-9a-f]{64}$/);
    expect(issued.hashedToken).not.toContain(issued.token.slice(8));
  });

  it("refuses anything not shaped exactly like a token", () => {
    expect(isManagementToken(`hqmt_v1_${"a".repeat(42)}`)).toBe(false);
    expect(isManagementToken(`hqdp_v1_${"a".repeat(43)}`)).toBe(false);
    expect(looksLikeManagementToken("hqmt_anything")).toBe(true);
    expect(looksLikeManagementToken("hqdp_v1_x")).toBe(false);
  });

  it("requires 32 bytes of entropy", () => {
    expect(() => issueManagementToken(new Uint8Array(16))).toThrow();
  });

  describe("capability cap", () => {
    it("keeps the role's own when none is asked for", () => {
      expect(capabilityCapFor("member", undefined)).toBeNull();
    });

    it("accepts a cap at or below the role, in canonical order", () => {
      expect(capabilityCapFor("member", ["deployment:publish", "workspace:view"])).toEqual([
        "workspace:view",
        "deployment:publish",
      ]);
    });

    it("never issues above the holder's role (0019 §3)", () => {
      expect(() => capabilityCapFor("member", ["credentials:manage"])).toThrow(/role/);
      expect(() => capabilityCapFor("analyst", ["workspace:view"])).toThrow(/role/);
      expect(() => capabilityCapFor("owner", ["root"])).toThrow(/Unknown/);
    });
  });

  describe("effective capabilities", () => {
    it("is the cap intersected with the live role", () => {
      expect(effectiveCapabilities("admin", ["workspace:view", "credentials:manage"])).toEqual([
        "workspace:view",
        "credentials:manage",
      ]);
      // Demoted from Admin to Developer: the cap no longer reaches keys.
      expect(effectiveCapabilities("member", ["workspace:view", "credentials:manage"])).toEqual([
        "workspace:view",
      ]);
    });

    it("is nothing for a removed or unknown role", () => {
      expect(effectiveCapabilities("", null)).toEqual([]);
      expect(effectiveCapabilities("superuser", null)).toEqual([]);
    });
  });
});
