import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  extractGatewayBearerToken,
  hashGatewayCredentialToken,
  isGatewayCredentialToken,
  issueGatewayCredentialToken,
} from "./token";

describe("gateway credential tokens", () => {
  // Stored digests depend on these exact bytes: a change here orphans every credential.
  it("keeps its token format, display prefix and stored digest (known answer)", () => {
    const issued = issueGatewayCredentialToken(new Uint8Array(32).fill(7));

    expect(issued.token).toBe("hqgw_v1_BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc");
    expect(issued.tokenPrefix).toBe("hqgw_v1_BwcHBwcH…");
    expect(issued.hashedToken).toBe(
      "594ab147b9761a75a1c74afc533aa60a98b6850d5bea0939f00979b0dbc3e097",
    );
    expect(hashGatewayCredentialToken(issued.token)).toBe(
      createHash("sha256")
        .update("hypequery:gateway-credential:v1\0")
        .update(issued.token)
        .digest("hex"),
    );
  });

  it("issues a recognizable token without storing the raw value", () => {
    const issued = issueGatewayCredentialToken(new Uint8Array(32).fill(7));

    expect(issued.token).toMatch(/^hqgw_v1_/);
    expect(isGatewayCredentialToken(issued.token)).toBe(true);
    expect(issued.hashedToken).toBe(hashGatewayCredentialToken(issued.token));
    expect(issued.hashedToken).not.toContain(issued.token);
    expect(issued.tokenPrefix).toMatch(/^hqgw_v1_.+…$/);
  });

  it("domain-separates gateway tokens from a plain SHA-256 digest", () => {
    const issued = issueGatewayCredentialToken(new Uint8Array(32).fill(9));

    expect(issued.hashedToken).not.toBe(createHash("sha256").update(issued.token).digest("hex"));
  });

  it("rejects malformed tokens and entropy", () => {
    expect(isGatewayCredentialToken("hqgw_v1_short")).toBe(false);
    expect(() => issueGatewayCredentialToken(new Uint8Array(31))).toThrow(
      "Gateway credential entropy must be 32 bytes.",
    );
  });

  it("extracts only an unambiguous gateway bearer credential", () => {
    const token = issueGatewayCredentialToken(new Uint8Array(32).fill(3)).token;

    expect(extractGatewayBearerToken(`Bearer ${token}`)).toBe(token);
    expect(extractGatewayBearerToken(`bearer ${token}`)).toBe(token);
    expect(extractGatewayBearerToken(token)).toBeNull();
    expect(extractGatewayBearerToken(`Bearer ${token}, Bearer ${token}`)).toBeNull();
  });
});
