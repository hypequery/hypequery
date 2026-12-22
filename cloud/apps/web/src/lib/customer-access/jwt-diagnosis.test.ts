import { describe, expect, it } from "vitest";
import { diagnoseCustomerJwt, type IssuerExpectations } from "./jwt-diagnosis";

const NOW = new Date("2026-11-01T12:00:00Z");
const nowSeconds = Math.floor(NOW.getTime() / 1_000);
const expected: IssuerExpectations = {
  issuer: "https://acme.us.auth0.com/",
  audience: "https://api.acme.com",
  algorithms: ["RS256"],
  subjectClaim: "sub",
  tenantClaim: "org_id",
  maxTokenLifetimeSeconds: 3_600,
};

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(
  payload: Record<string, unknown>,
  header: Record<string, unknown> = { alg: "RS256" },
) {
  return `${encode(header)}.${encode({
    iss: expected.issuer,
    aud: expected.audience,
    sub: "user-1",
    org_id: "northwind",
    iat: nowSeconds - 60,
    exp: nowSeconds + 600,
    ...payload,
  })}.c2ln`;
}

describe("sample token diagnosis", () => {
  it("reads the customer from a token the gateway would accept", () => {
    expect(diagnoseCustomerJwt(token({}), expected, NOW)).toEqual({
      ok: true,
      tenantId: "northwind",
    });
    // An audience list counts when it includes the expected one.
    expect(diagnoseCustomerJwt(token({ aud: ["x", expected.audience] }), expected, NOW).ok).toBe(
      true,
    );
  });

  it("names the first thing the gateway would refuse", () => {
    const failure = (payload: Record<string, unknown>, header?: Record<string, unknown>) => {
      const result = diagnoseCustomerJwt(token(payload, header), expected, NOW);
      return result.ok ? null : result.failure;
    };
    expect(failure({}, { alg: "HS256" })).toEqual({
      code: "algorithm-not-allowed",
      algorithm: "HS256",
    });
    expect(failure({ iss: "https://evil" })).toEqual({
      code: "issuer-mismatch",
      expected: expected.issuer,
      actual: "https://evil",
    });
    expect(failure({ aud: "https://other" })).toEqual({
      code: "audience-mismatch",
      expected: expected.audience,
      actual: ["https://other"],
    });
    expect(failure({ exp: nowSeconds - 120 })).toEqual({ code: "token-expired" });
    expect(failure({ exp: undefined })).toEqual({ code: "token-expired" });
    expect(failure({ iat: nowSeconds, exp: nowSeconds + 7_200 })).toEqual({
      code: "token-lifetime-too-long",
      maxSeconds: 3_600,
    });
    expect(failure({ sub: undefined })).toEqual({ code: "subject-claim-missing", claim: "sub" });
    expect(failure({ org_id: undefined })).toEqual({
      code: "tenant-claim-missing",
      claim: "org_id",
    });
    expect(failure({ org_id: "has spaces" })).toEqual({
      code: "tenant-invalid",
      tenantId: "has spaces",
    });
  });

  it("refuses something that isn't a JWT", () => {
    expect(diagnoseCustomerJwt("not-a-token", expected, NOW)).toEqual({
      ok: false,
      failure: { code: "token-unreadable" },
    });
  });
});
