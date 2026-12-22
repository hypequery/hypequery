import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consumeStart: vi.fn(),
  createRequest: vi.fn(),
  readRequest: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "198.51.100.7" }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/limits/limiter-store", () => ({ postgresGatewayLimiterStore: {} }));
vi.mock("@/lib/cli-auth/device-rate-limit", async (original) => ({
  ...(await original<object>()),
  consumeCliAuthorizationStart: mocks.consumeStart,
}));
vi.mock("@/lib/cli-auth/store", () => ({
  createCliAuthorizationRequest: mocks.createRequest,
  readCliAuthorizationRequest: mocks.readRequest,
}));
vi.mock("@/lib/cli-auth/membership", () => ({ readCliMembership: vi.fn() }));
vi.mock("@/lib/projects/provisioning", () => ({}));

import CliAuthorizePage from "./page";

const request = {
  redirect_uri: "http://127.0.0.1:4000/callback",
  code_challenge: "a".repeat(43),
  code_challenge_method: "S256",
  state: "s".repeat(43),
};
const open = (params: Record<string, string>) =>
  CliAuthorizePage({ searchParams: Promise.resolve(params) });

describe("a signed-out visit to /cli/authorize", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue(null);
    mocks.createRequest.mockResolvedValue("parked-id");
  });

  it("parks the request, counted against the client's address, and signs in", async () => {
    mocks.consumeStart.mockResolvedValue({ allowed: true });
    await expect(open(request)).rejects.toThrow(
      `redirect:/login?callbackUrl=${encodeURIComponent("/cli/authorize?request=parked-id")}`,
    );
    expect(mocks.consumeStart).toHaveBeenCalledWith("198.51.100.7");
  });

  it("writes nothing once that address is over its limit", async () => {
    mocks.consumeStart.mockResolvedValue({ allowed: false, retryAfterSeconds: 6 });
    const page = (await open(request)) as { props: { title: string } };
    expect(page.props.title).toBe("Too many attempts");
    expect(mocks.createRequest).not.toHaveBeenCalled();
  });

  it("doesn't count reopening a request that is already parked", async () => {
    mocks.readRequest.mockResolvedValue({
      redirectUri: request.redirect_uri,
      codeChallenge: request.code_challenge,
      state: request.state,
      branch: null,
      managementToken: false,
    });
    await expect(open({ request: "parked-id" })).rejects.toThrow("redirect:/login");
    expect(mocks.consumeStart).not.toHaveBeenCalled();
    expect(mocks.createRequest).not.toHaveBeenCalled();
  });
});
