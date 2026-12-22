import { describe, expect, it } from "vitest";
import {
  authorizeUrlFromSignedQuery,
  isSignedOAuthQuery,
  requiresFreshSignIn,
  signedQueryIssuedAt,
} from "./login-resume";

const signed =
  "response_type=code&client_id=https%3A%2F%2Fclaude.ai%2Foauth%2Fclaude-code-client-metadata" +
  "&redirect_uri=http%3A%2F%2Flocalhost%3A3118%2Fcallback&state=abc&prompt=login+consent" +
  "&resource=https%3A%2F%2Fapp.hypequery.com%2Fmcp&exp=1900000000&ba_iat=1&ba_param=client_id" +
  "&ba_param=state&sig=xyz";

describe("isSignedOAuthQuery", () => {
  it("recognises the provider's signed authorization query", () => {
    expect(isSignedOAuthQuery(new URLSearchParams(signed))).toBe(true);
  });

  it.each([
    "callbackUrl=/datasets",
    "response_type=code&client_id=x&exp=1",
    "response_type=token&client_id=x&exp=1&sig=s",
    "response_type=code&client_id=x&exp=1&sig=a&sig=b",
  ])("ignores %s", (query) => {
    expect(isSignedOAuthQuery(new URLSearchParams(query))).toBe(false);
  });
});

describe("authorizeUrlFromSignedQuery", () => {
  it("re-enters authorize with the client's parameters, minus the signature and a satisfied prompt=login", () => {
    const url = new URL(authorizeUrlFromSignedQuery(signed, true), "https://app.hypequery.com");
    expect(url.pathname).toBe("/api/auth/oauth2/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "https://claude.ai/oauth/claude-code-client-metadata",
      redirect_uri: "http://localhost:3118/callback",
      state: "abc",
      prompt: "consent",
      resource: "https://app.hypequery.com/mcp",
    });
  });

  it("keeps prompt=login and max_age when no sign-in happened since the query was signed", () => {
    const url = new URL(
      authorizeUrlFromSignedQuery(`${signed}&max_age=60`, false),
      "https://app.hypequery.com",
    );
    expect(url.searchParams.get("prompt")).toBe("login consent");
    expect(url.searchParams.get("max_age")).toBe("60");
    expect(url.searchParams.has("sig")).toBe(false);
  });

  it("drops prompt and max_age after a fresh sign-in when they were all it asked for", () => {
    const url = authorizeUrlFromSignedQuery(
      "response_type=code&client_id=x&prompt=create&max_age=0&sig=s",
      true,
    );
    expect(url).toBe("/api/auth/oauth2/authorize?response_type=code&client_id=x");
  });
});

describe("requiresFreshSignIn", () => {
  it.each([
    ["prompt=login", true],
    ["prompt=consent+create", true],
    ["max_age=0", true],
    ["prompt=consent", false],
    ["", false],
  ])("%s → %s", (query, expected) => {
    expect(requiresFreshSignIn(new URLSearchParams(query))).toBe(expected);
  });
});

describe("signedQueryIssuedAt", () => {
  it("reads ba_iat and ignores missing or invalid values", () => {
    expect(signedQueryIssuedAt("ba_iat=1700000000000")).toBe(1_700_000_000_000);
    expect(signedQueryIssuedAt("ba_iat=nope")).toBeNull();
    expect(signedQueryIssuedAt("x=1")).toBeNull();
  });
});
