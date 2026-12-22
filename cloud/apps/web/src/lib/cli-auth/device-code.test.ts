import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  formatUserCode,
  hashDeviceCode,
  hashUserCode,
  isDeviceCode,
  issueDeviceCode,
  issueUserCode,
  normalizeUserCode,
} from "./device-code";
import { USER_CODE_ALPHABET } from "./user-code";

describe("device codes", () => {
  // Stored digests depend on these exact bytes: a change here orphans every pending sign-in.
  it("keeps its code format and stored digests (known answer)", () => {
    const issued = issueDeviceCode(new Uint8Array(32).fill(7));
    expect(issued.code).toBe("hqdc_v1_BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc");
    expect(issued.hashedCode).toBe(
      "e4bdb51816bb95f0ad938ee44b50372b6b4d2119a6376eda864f77d4796167d6",
    );
    expect(hashDeviceCode(issued.code)).toBe(
      createHash("sha256")
        .update("hypequery:cli-device-code:v1\0")
        .update(issued.code)
        .digest("hex"),
    );
    expect(hashUserCode("BCDFGHJK")).toBe(
      "3d9179e448da0e1af1402bc7299b2c581c5bb505b2868082020c3c0cc5192ba4",
    );
  });

  it("issues a 256-bit hqdc_v1_ code and a domain-separated digest", () => {
    const issued = issueDeviceCode(new Uint8Array(32).fill(7));
    expect(isDeviceCode(issued.code)).toBe(true);
    expect(issued.hashedCode).toBe(hashDeviceCode(issued.code));
    expect(issued.hashedCode).toMatch(/^[0-9a-f]{64}$/);
    expect(() => issueDeviceCode(new Uint8Array(16))).toThrow();
    expect(isDeviceCode("hqdc_v1_short")).toBe(false);
    expect(isDeviceCode(`hqmt_v1_${"a".repeat(43)}`)).toBe(false);
  });

  it("hashes user codes and device codes in different domains", () => {
    expect(hashUserCode("BCDFGHJK")).not.toBe(hashDeviceCode("BCDFGHJK"));
  });
});

describe("user codes", () => {
  it("draws eight letters from the unambiguous alphabet", () => {
    for (let i = 0; i < 200; i += 1) {
      const code = issueUserCode();
      expect(code).toMatch(new RegExp(`^[${USER_CODE_ALPHABET}]{8}$`));
    }
    expect(USER_CODE_ALPHABET).not.toMatch(/[AEIOUY01]/);
  });

  it("rejects bytes that would bias the alphabet", () => {
    // 255 and 240 are rejected; 0 → B, 19 → Z, 239 → Z (239 % 20 = 19).
    let call = 0;
    const random = () =>
      call++ === 0 ? Uint8Array.from([255, 240, 0, 19, 239, 0, 0, 0, 0, 0]) : new Uint8Array(16);
    expect(issueUserCode(random)).toBe("BZZBBBBB");
  });

  it("normalizes what people type and formats it for display", () => {
    expect(normalizeUserCode("bcdf-ghjk")).toBe("BCDFGHJK");
    expect(normalizeUserCode(" BCDF GHJK ")).toBe("BCDFGHJK");
    expect(normalizeUserCode("BCDF-GHJA")).toBeNull();
    expect(normalizeUserCode("BCDF-GHJ")).toBeNull();
    expect(normalizeUserCode("//evil.example")).toBeNull();
    expect(normalizeUserCode("B".repeat(40))).toBeNull();
    expect(formatUserCode("BCDFGHJK")).toBe("BCDF-GHJK");
  });
});
