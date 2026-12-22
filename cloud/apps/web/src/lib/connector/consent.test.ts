import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), getOrganizationContext: vi.fn() }));

vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationContext: mocks.getOrganizationContext,
}));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/mcp-oauth/provider-resource", () => ({}));

import { connectorConsentFor, isConnectorConsent } from "./consent";

const query = (overrides: Record<string, string> = {}) =>
  new URLSearchParams({
    client_id: "client-id",
    response_type: "code",
    resource: "https://cloud.hypequery.com/mcp",
    scope: "data:read manage:read offline_access",
    sig: "signed",
    ...overrides,
  }).toString();

describe("connector consent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.hypequery.com");
    mocks.getSession.mockResolvedValue({ user: { id: "user-id" } });
    mocks.getOrganizationContext.mockResolvedValue({
      organization: { id: "organization-id", name: "Acme" },
      membership: { role: "analyst" },
    });
  });

  it("tells connector consent apart from a per-target endpoint's", () => {
    expect(isConnectorConsent(query())).toBe(true);
    expect(
      isConnectorConsent(query({ resource: "https://cloud.hypequery.com/api/gateway/a/b/mcp" })),
    ).toBe(false);
  });

  it("lets any member approve, for exactly the connector scopes asked for", async () => {
    await expect(connectorConsentFor(new Headers(), query())).resolves.toEqual({
      userId: "user-id",
      clientId: "client-id",
      issuer: "https://cloud.hypequery.com",
      resource: "https://cloud.hypequery.com/mcp",
      organizationId: "organization-id",
      organizationName: "Acme",
      role: "analyst",
      scopes: ["data:read", "manage:read"],
    });
  });

  it("refuses a request that asks for no connector scope, or a signed-out member", async () => {
    await expect(
      connectorConsentFor(new Headers(), query({ scope: "mcp:invoke" })),
    ).resolves.toEqual({
      status: 400,
      error: "The client asked for no hypequery access.",
    });
    mocks.getSession.mockResolvedValue(null);
    await expect(connectorConsentFor(new Headers(), query())).resolves.toMatchObject({
      status: 401,
    });
  });
});
