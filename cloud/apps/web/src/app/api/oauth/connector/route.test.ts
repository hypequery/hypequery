import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handler: vi.fn(),
  resolveConnectorConsentContext: vi.fn(),
  approveConnectorGrant: vi.fn(),
  ensureConnectorOAuthResource: vi.fn(),
}));
vi.mock("@/auth", () => ({ auth: { handler: mocks.handler } }));
vi.mock("@/lib/connector/consent", () => ({
  resolveConnectorConsentContext: mocks.resolveConnectorConsentContext,
}));
vi.mock("@/lib/connector/oauth", () => ({
  approveConnectorGrant: mocks.approveConnectorGrant,
  ensureConnectorOAuthResource: mocks.ensureConnectorOAuthResource,
}));

import { POST } from "./route";

const post = (accept: boolean) =>
  POST(
    new Request("https://cloud.example.com/api/oauth/connector", {
      method: "POST",
      body: JSON.stringify({ oauthQuery: "client_id=c1", accept }),
    }),
  );

describe("connector consent", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.resolveConnectorConsentContext.mockResolvedValue({
      issuer: "https://cloud.example.com",
      resource: "https://cloud.example.com/mcp",
      userId: "user-1",
      clientId: "c1",
      organizationId: "org-1",
      scopes: ["read"],
    });
    mocks.handler.mockImplementation(async () =>
      Response.json({ url: "https://client.example/callback" }),
    );
  });

  it("records the grant only when the member approves", async () => {
    expect(await (await post(false)).json()).toEqual({
      redirectTo: "https://client.example/callback",
    });
    expect(mocks.approveConnectorGrant).not.toHaveBeenCalled();
    await post(true);
    expect(mocks.approveConnectorGrant).toHaveBeenCalledOnce();
  });

  it("answers a failure as JSON the consent page can show", async () => {
    mocks.approveConnectorGrant.mockRejectedValue(new Error("db"));

    const response = await post(true);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Could not complete the connection." });
  });
});
