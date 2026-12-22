import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readEmbedOidcClient: vi.fn(),
  saveEmbedOidcClient: vi.fn(),
  deleteEmbedOidcClient: vi.fn(),
  publicHttpsGet: vi.fn(),
  endpointSlugForProject: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/tenant-mcp/oidc-client-store", () => ({
  EmbedOidcPrerequisiteError: class extends Error {},
  readEmbedOidcClient: mocks.readEmbedOidcClient,
  saveEmbedOidcClient: mocks.saveEmbedOidcClient,
  deleteEmbedOidcClient: mocks.deleteEmbedOidcClient,
}));
vi.mock("@/lib/http/public-https-get", () => ({ publicHttpsGet: mocks.publicHttpsGet }));
vi.mock("@/lib/endpoints/customer-target", () => ({
  endpointSlugForProject: mocks.endpointSlugForProject,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { EmbedOidcPrerequisiteError } from "@/lib/tenant-mcp/oidc-client-store";
import { DELETE, GET, PUT } from "./route";

const URL = "https://cloud.hypequery.com/api/embed/oidc-client";
const ISSUER = "https://acme.eu.auth0.com/";
const discovery = {
  issuer: ISSUER,
  authorization_endpoint: "https://acme.eu.auth0.com/authorize",
  token_endpoint: "https://acme.eu.auth0.com/oauth/token",
  jwks_uri: "https://acme.eu.auth0.com/.well-known/jwks.json",
  id_token_signing_alg_values_supported: ["RS256"],
};
const put = (body: unknown) => PUT(new Request(URL, { method: "PUT", body: JSON.stringify(body) }));
const as = (role: string) => ({
  membership: { role },
  organization: { id: "org-1" },
  session: { user: { id: "user-1" } },
});

describe("tenant OIDC sign-in settings route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue(as("admin"));
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "proj-1" } });
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.endpointSlugForProject.mockResolvedValue("orders-123");
    mocks.publicHttpsGet.mockResolvedValue(JSON.stringify(discovery));
    mocks.readEmbedOidcClient.mockResolvedValue(null);
    mocks.saveEmbedOidcClient.mockImplementation(async (_env, input) => ({
      id: "c-1",
      issuer: input.issuer,
      clientId: input.clientId,
      revision: 1,
    }));
    mocks.deleteEmbedOidcClient.mockResolvedValue(true);
  });

  it("discovers the provider, saves it, and gives the redirect URI to register", async () => {
    const response = await put({ issuer: ISSUER, clientId: "cloud", clientSecret: "s3cret" });
    expect(response.status).toBe(200);
    expect(mocks.publicHttpsGet).toHaveBeenCalledWith(
      "https://acme.eu.auth0.com/.well-known/openid-configuration",
      expect.anything(),
    );
    expect(mocks.saveEmbedOidcClient).toHaveBeenCalledWith(
      "proj-1",
      { issuer: ISSUER, clientId: "cloud", clientSecret: "s3cret" },
      expect.objectContaining({ tokenEndpoint: discovery.token_endpoint }),
      "user-1",
    );
    const body = await response.json();
    expect(body).toMatchObject({
      redirectUri: "https://orders-123.hypequery.app/oauth/callback",
      mcpUrl: "https://orders-123.hypequery.app/mcp",
    });
    expect(JSON.stringify(body)).not.toContain("s3cret");
  });

  it("names a discovery problem instead of saving", async () => {
    mocks.publicHttpsGet.mockResolvedValue(
      JSON.stringify({ ...discovery, issuer: "https://elsewhere.example/" }),
    );
    const response = await put({ issuer: ISSUER, clientId: "cloud", clientSecret: "s" });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain("different issuer");
    mocks.publicHttpsGet.mockRejectedValue(new Error("unreachable"));
    expect((await put({ issuer: ISSUER, clientId: "cloud", clientSecret: "s" })).status).toBe(400);
    expect((await put({ issuer: "http://acme.example", clientId: "cloud" })).status).toBe(400);
    expect(mocks.saveEmbedOidcClient).not.toHaveBeenCalled();
  });

  it("requires the JWT issuer first, and a secret to create", async () => {
    mocks.saveEmbedOidcClient.mockRejectedValueOnce(new EmbedOidcPrerequisiteError());
    expect((await put({ issuer: ISSUER, clientId: "cloud", clientSecret: "s" })).status).toBe(409);
    mocks.saveEmbedOidcClient.mockResolvedValueOnce("secret-required");
    expect((await put({ issuer: ISSUER, clientId: "cloud" })).status).toBe(400);
  });

  it("needs embed and credential management to change it, and never returns the secret", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(as("member"));
    expect((await GET(new Request(URL))).status).toBe(200);
    expect((await put({ issuer: ISSUER, clientId: "cloud", clientSecret: "s" })).status).toBe(403);
    expect((await DELETE(new Request(URL, { method: "DELETE" }))).status).toBe(403);
    mocks.getOrganizationRequestContext.mockResolvedValue(as("admin"));
    mocks.isSameOriginRequest.mockReturnValue(false);
    expect((await put({ issuer: ISSUER, clientId: "cloud", clientSecret: "s" })).status).toBe(403);
    expect(mocks.saveEmbedOidcClient).not.toHaveBeenCalled();
    mocks.isSameOriginRequest.mockReturnValue(true);
    expect((await DELETE(new Request(URL, { method: "DELETE" }))).status).toBe(200);
    expect(mocks.deleteEmbedOidcClient).toHaveBeenCalledWith("proj-1", "user-1");
  });
});
