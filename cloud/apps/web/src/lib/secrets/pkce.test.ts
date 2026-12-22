import { describe, expect, it } from "vitest";
import { isPkceS256Challenge, isPkceVerifier, pkceS256Challenge, verifyPkceS256 } from "./pkce";

describe("PKCE S256", () => {
  // RFC 7636 appendix B.
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

  it("matches the RFC's example and refuses anything else", () => {
    expect(pkceS256Challenge(verifier)).toBe(challenge);
    expect(verifyPkceS256(verifier, challenge)).toBe(true);
    expect(verifyPkceS256(`${verifier.slice(0, -1)}A`, challenge)).toBe(false);
    expect(verifyPkceS256("b".repeat(43), pkceS256Challenge("a".repeat(43)))).toBe(false);
    expect(verifyPkceS256(null, challenge)).toBe(false);
  });

  it("refuses a verifier or challenge of the wrong shape, even when they match", () => {
    expect(verifyPkceS256("short", pkceS256Challenge("short"))).toBe(false);
    expect(verifyPkceS256("a".repeat(129), pkceS256Challenge("a".repeat(129)))).toBe(false);
    expect(verifyPkceS256(verifier, `${challenge}=`)).toBe(false);
    expect(verifyPkceS256(verifier, challenge.slice(0, -1))).toBe(false);
  });

  it("accepts only an S256-shaped challenge", () => {
    expect(isPkceS256Challenge(challenge)).toBe(true);
    expect(isPkceS256Challenge("plain-verifier")).toBe(false);
    expect(isPkceS256Challenge(`${challenge.slice(0, -1)}+`)).toBe(false);
    expect(isPkceS256Challenge(null)).toBe(false);
  });

  it("accepts verifiers of 43 to 128 unreserved characters", () => {
    expect(isPkceVerifier(verifier)).toBe(true);
    expect(isPkceVerifier("a.b_c~d-".repeat(16))).toBe(true);
    expect(isPkceVerifier("a".repeat(42))).toBe(false);
    expect(isPkceVerifier("a".repeat(129))).toBe(false);
    expect(isPkceVerifier(`${"a".repeat(42)}+`)).toBe(false);
    expect(isPkceVerifier(null)).toBe(false);
  });
});
