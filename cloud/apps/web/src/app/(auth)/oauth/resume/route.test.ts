import { NextRequest } from "next/server";
import { makeSignature } from "better-auth/crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "resume-test-secret-at-least-32-characters";
const mocks = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock("@/lib/config/server-environment", () => ({
  serverEnvironment: () => ({ authSecret: SECRET }),
}));
vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));

import { GET } from "./route";

/** Signs a query the way the provider does: sorted entries, HMAC over the rest. */
async function sign(query: string, secret = SECRET) {
  const params = new URLSearchParams(query);
  const canonical = new URLSearchParams(
    [...params.entries()].sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : 1)),
  );
  params.set("sig", await makeSignature(canonical.toString(), secret));
  return params.toString();
}

const ISSUED_AT = Date.now() - 60_000;
const future = () => Math.floor(Date.now() / 1000) + 300;
const base = (exp: number, prompt = "consent") =>
  `response_type=code&client_id=https%3A%2F%2Fclaude.ai%2Fmeta&redirect_uri=http%3A%2F%2Flocalhost%3A3118%2Fcallback&state=s1&prompt=${encodeURIComponent(prompt)}&exp=${exp}&ba_iat=${ISSUED_AT}`;

function resume(cookie?: string, extra: Record<string, string> = {}) {
  const headers = new Headers(extra);
  // As a browser sends it back: Next set it URL-encoded.
  if (cookie !== undefined) headers.set("cookie", `hq_oauth_resume=${encodeURIComponent(cookie)}`);
  // The origin Cloud Run hands the container, which must never reach the browser.
  return GET(new NextRequest("https://0.0.0.0:8080/oauth/resume", { headers }));
}

const sessionCreated = (at: number) => ({ session: { createdAt: new Date(at) }, user: {} });
const deletesCookie = (response: Response) =>
  expect(response.headers.get("set-cookie")).toMatch(
    /^hq_oauth_resume=;.*(Max-Age=0|Expires=Thu, 01 Jan 1970)/i,
  );

describe("GET /oauth/resume", () => {
  beforeEach(() => {
    mocks.getSession.mockReset();
    mocks.getSession.mockResolvedValue(sessionCreated(ISSUED_AT + 1_000));
  });

  it("sends a pending, validly signed authorization back into authorize and spends the cookie", async () => {
    const response = await resume(await sign(base(future())));
    const location = new URL(response.headers.get("location")!, "https://app.hypequery.com");
    // Relative, so it lands on whatever public host the browser is on.
    expect(response.headers.get("location")).toMatch(/^\/api\/auth\/oauth2\/authorize\?/);
    expect(location.pathname).toBe("/api/auth/oauth2/authorize");
    expect(location.searchParams.get("client_id")).toBe("https://claude.ai/meta");
    expect(location.searchParams.get("redirect_uri")).toBe("http://localhost:3118/callback");
    expect(location.searchParams.get("state")).toBe("s1");
    expect(location.searchParams.has("sig")).toBe(false);
    expect(response.headers.get("cache-control")).toBe("no-store");
    deletesCookie(response);
  });

  it("drops prompt=login only for a session created after the request was signed", async () => {
    const cookie = await sign(base(future(), "login consent"));
    const fresh = new URL((await resume(cookie)).headers.get("location")!, "https://x");
    expect(fresh.searchParams.get("prompt")).toBe("consent");

    mocks.getSession.mockResolvedValue(sessionCreated(ISSUED_AT - 1_000));
    const stale = new URL((await resume(cookie)).headers.get("location")!, "https://x");
    expect(stale.searchParams.get("prompt")).toBe("login consent");
  });

  it("leaves the pending request alone for a router prefetch", async () => {
    const response = await resume(await sign(base(future())), { "next-router-prefetch": "1" });
    expect(response.status).toBe(204);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it.each([
    ["no pending request", undefined],
    ["a forged signature", "forged"],
    ["an expired request", "expired"],
  ])("lands on the home page with %s", async (_, kind) => {
    const cookie =
      kind === "forged"
        ? await sign(base(future()), "another-secret-at-least-32-characters!!")
        : kind === "expired"
          ? await sign(base(Math.floor(Date.now() / 1000) - 5))
          : undefined;
    const response = await resume(cookie);
    expect(response.headers.get("location")).toBe("/");
    if (cookie === undefined) expect(response.headers.get("set-cookie")).toBeNull();
    else deletesCookie(response);
  });
});
