import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readEmbedJwtIssuer: vi.fn(),
  saveEmbedJwtIssuer: vi.fn(),
  deleteEmbedJwtIssuer: vi.fn(),
  checkJwks: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/embed-jwt/store", () => ({
  EmbedJwtIssuerReferenceError: class extends Error {},
  readEmbedJwtIssuer: mocks.readEmbedJwtIssuer,
  saveEmbedJwtIssuer: mocks.saveEmbedJwtIssuer,
  deleteEmbedJwtIssuer: mocks.deleteEmbedJwtIssuer,
}));
vi.mock("@/lib/embed-jwt/jwks", () => ({ checkJwks: mocks.checkJwks }));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { DELETE, GET, PUT } from "./route";

const URL = "https://cloud.hypequery.com/api/embed/jwt-issuer";
const config = {
  credentialId: "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b",
  issuer: "https://acme.eu.auth0.com/",
  audience: "https://api.acme.example",
  jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
  tenantClaim: "https://acme.example/org_id",
  defaultPermissionSetId: "8e1d3d2f-4c9b-4a7f-8b62-3d5e7f9a1b2c",
};
const put = (body: unknown) => PUT(new Request(URL, { method: "PUT", body: JSON.stringify(body) }));

describe("embed JWT issuer route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue({
      membership: { role: "admin" },
      organization: { id: "org-1" },
      session: { user: { id: "user-1" } },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "proj-1" } });
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.checkJwks.mockResolvedValue({ keyCount: 2 });
    mocks.saveEmbedJwtIssuer.mockImplementation(async (_env, input) => ({ id: "i-1", ...input }));
    mocks.readEmbedJwtIssuer.mockResolvedValue(null);
    mocks.deleteEmbedJwtIssuer.mockResolvedValue(true);
  });

  it("saves a valid configuration after checking its key set", async () => {
    const response = await put(config);
    expect(response.status).toBe(200);
    expect(mocks.checkJwks).toHaveBeenCalledWith(config.jwksUri);
    expect(mocks.saveEmbedJwtIssuer).toHaveBeenCalledWith(
      "proj-1",
      expect.objectContaining({ algorithms: ["ES256", "RS256"], subjectClaim: "sub" }),
      "user-1",
    );
  });

  it("lets the app keep the credential when no key is named", async () => {
    const withoutKey = { ...config, credentialId: undefined };
    expect((await put({ ...withoutKey, roles: ["viewer"], scopes: ["orders:read"] })).status).toBe(
      200,
    );
    expect(mocks.saveEmbedJwtIssuer).toHaveBeenCalledWith(
      "proj-1",
      expect.objectContaining({ credentialId: null, roles: ["viewer"], scopes: ["orders:read"] }),
      "user-1",
    );
    // A named key brings its own roles and scopes.
    mocks.saveEmbedJwtIssuer.mockClear();
    expect((await put({ ...config, roles: ["viewer"] })).status).toBe(400);
    expect(mocks.saveEmbedJwtIssuer).not.toHaveBeenCalled();
  });

  it("refuses a key set it can't fetch, without saving", async () => {
    mocks.checkJwks.mockRejectedValue(new Error("private address"));
    expect((await put(config)).status).toBe(400);
    expect(mocks.saveEmbedJwtIssuer).not.toHaveBeenCalled();
  });

  it.each([
    ["an http JWKS URL", { ...config, jwksUri: "http://acme.example/jwks.json" }],
    ["a symmetric algorithm", { ...config, algorithms: ["HS256"] }],
    ["neither a set claim nor a default set", { ...config, defaultPermissionSetId: null }],
    ["an unknown field", { ...config, secret: "shh" }],
    ["a registered claim as the tenant", { ...config, tenantClaim: "aud" }],
  ])("refuses %s", async (_, body) => {
    expect((await put(body)).status).toBe(400);
    expect(mocks.saveEmbedJwtIssuer).not.toHaveBeenCalled();
  });

  it("reports a replace over someone else's change, or over an existing one without a revision", async () => {
    mocks.saveEmbedJwtIssuer.mockResolvedValue("stale");
    expect((await put({ ...config, expectedRevision: 1 })).status).toBe(409);
    mocks.saveEmbedJwtIssuer.mockResolvedValue("exists");
    expect((await put(config)).status).toBe(409);
  });

  it("lets Developers read but not change it", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      membership: { role: "member" },
      organization: { id: "org-1" },
      session: { user: { id: "user-1" } },
    });
    expect((await GET(new Request(URL))).status).toBe(200);
    expect((await put(config)).status).toBe(403);
    expect((await DELETE(new Request(URL, { method: "DELETE" }))).status).toBe(403);
    expect(mocks.checkJwks).not.toHaveBeenCalled();
  });
});
