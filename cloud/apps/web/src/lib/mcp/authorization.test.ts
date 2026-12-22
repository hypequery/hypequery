import { TokenVerificationUnavailableError } from "@/lib/mcp-oauth/introspection";
import { describe, expect, it, vi } from "vitest";
import { MCP_REQUIRED_SCOPE } from "@/lib/endpoints/mcp-scope";
import { authorizeMcpRequest, type McpAuthorizationDependencies } from "./authorization";

const TARGET = { project: "acme", environment: "production" } as never;
const ENDPOINT = "https://cloud.example.com/api/gateway/acme/mcp";
const TOKEN = `hqgw_v1_${"a".repeat(43)}`;

function credential(overrides: Record<string, unknown> = {}) {
  return {
    credentialId: "cred-1",
    projectId: "env-1",
    kind: "server" as const,
    roles: ["analyst"],
    scopes: [MCP_REQUIRED_SCOPE, "orders:read"],
    tenantAuthority: { kind: "bound" as const, tenants: ["customer-42"] },
    ...overrides,
  };
}

function request(headers: Record<string, string> = {}): Request {
  return new Request(ENDPOINT, { method: "POST", headers });
}

function deps(overrides: McpAuthorizationDependencies = {}): McpAuthorizationDependencies {
  return {
    authenticateCredential: vi.fn(async () => credential()) as never,
    getSession: vi.fn(async () => ({ user: { id: "user-1" } })),
    resolveAccess: vi.fn(async () => ({
      projectId: "env-1",
      organizationId: "org-1",
    })) as never,
    isTenantDisabled: vi.fn(async () => false),
    ...overrides,
  };
}

describe("MCP gateway authorization", () => {
  // -- scoped API tokens ---------------------------------------------------

  it("refuses a credential whose customer the project disabled", async () => {
    const isTenantDisabled = vi.fn(async () => true);
    const outcome = await authorizeMcpRequest(
      request({ authorization: `Bearer ${TOKEN}` }),
      TARGET,
      deps({ isTenantDisabled }),
    );

    expect(isTenantDisabled).toHaveBeenCalledWith("env-1", "customer-42");
    expect(outcome).toEqual({
      ok: false,
      reason: "tenant-forbidden",
      refusal: {
        code: "HQ_CLOUD_ACCESS_TENANT_DISABLED",
        projectId: "env-1",
        credentialId: "cred-1",
        tenantId: "customer-42",
      },
    });
  });

  it("asks nothing about customers for a credential that resolves no tenant", async () => {
    const isTenantDisabled = vi.fn(async () => true);
    const outcome = await authorizeMcpRequest(
      request({ authorization: `Bearer ${TOKEN}` }),
      TARGET,
      deps({
        authenticateCredential: vi.fn(async () =>
          credential({ tenantAuthority: { kind: "trusted-server" } }),
        ) as never,
        isTenantDisabled,
      }),
    );

    expect(outcome.ok).toBe(true);
    expect(isTenantDisabled).not.toHaveBeenCalled();
  });

  it("turns a scoped credential into a deployment principal", async () => {
    const outcome = await authorizeMcpRequest(
      request({ authorization: `Bearer ${TOKEN}` }),
      TARGET,
      deps(),
    );

    expect(outcome).toEqual({
      ok: true,
      context: {
        principal: {
          subject: "cred-1",
          roles: ["analyst"],
          scopes: [MCP_REQUIRED_SCOPE, "orders:read"],
        },
        projectId: "env-1",
        actor: { kind: "credential", credentialId: "cred-1" },
        tenantId: "customer-42",
      },
    });
  });

  it("names the user an OAuth grant acts for, so their per-user limits apply", async () => {
    const outcome = await authorizeMcpRequest(
      request({ authorization: `Bearer hqmcp_${"b".repeat(40)}` }),
      TARGET,
      deps({
        authenticateOAuthCredential: vi.fn(async () =>
          credential({ credentialId: "grant-1", kind: "oauth", userId: "user-7" }),
        ) as never,
      }),
    );
    expect(outcome).toMatchObject({
      ok: true,
      context: {
        actor: { kind: "credential", credentialId: "grant-1" },
        user: { userId: "user-7" },
      },
    });
  });

  it("answers an OAuth token it can't check right now as unavailable, not invalid", async () => {
    const outcome = await authorizeMcpRequest(
      request({ authorization: `Bearer hqmcp_${"b".repeat(40)}` }),
      TARGET,
      deps({
        authenticateOAuthCredential: vi.fn(async () => {
          throw new TokenVerificationUnavailableError(429);
        }) as never,
      }),
    );
    expect(outcome).toMatchObject({ ok: false, reason: "verification-unavailable" });
  });

  it("names no user for an API key, which never spends per-user limits", async () => {
    const outcome = await authorizeMcpRequest(
      request({ authorization: `Bearer ${TOKEN}` }),
      TARGET,
      deps({
        // Even a stray userId on a server credential does not make it a user.
        authenticateCredential: vi.fn(async () => credential({ userId: "user-7" })) as never,
      }),
    );
    expect(outcome.ok && outcome.context.user).toBeUndefined();
  });

  it("authenticates an embed token only as an end user (decision 0015 amended)", async () => {
    const authenticateCredential = vi.fn(async () => credential());
    const getSession = vi.fn(async () => ({ user: { id: "user-1" } }));
    const authenticateEndUser = vi.fn(async () => ({
      ok: false as const,
      reason: "unauthenticated" as const,
    }));
    const outcome = await authorizeMcpRequest(
      request({
        authorization: `Bearer hqemb_v1_${"a".repeat(20)}.${"b".repeat(20)}.${"c".repeat(20)}`,
      }),
      TARGET,
      deps({
        authenticateCredential: authenticateCredential as never,
        getSession,
        authenticateEndUser: authenticateEndUser as never,
      }),
    );

    // Never as a gateway key or an app session, whatever the token says.
    expect(outcome).toEqual({ ok: false, reason: "invalid-credential" });
    expect(authenticateEndUser).toHaveBeenCalledTimes(1);
    expect(authenticateCredential).not.toHaveBeenCalled();
    expect(getSession).not.toHaveBeenCalled();
  });

  it("asks the store for this target, so another project cannot authenticate", async () => {
    const authenticateCredential = vi.fn(async () => null);
    const outcome = await authorizeMcpRequest(
      request({ authorization: `Bearer ${TOKEN}` }),
      TARGET,
      deps({ authenticateCredential: authenticateCredential as never }),
    );

    // Cross-project isolation lives in the store's query, which is given the
    // target rather than trusted to have been checked earlier.
    expect(authenticateCredential).toHaveBeenCalledWith(TOKEN, TARGET);
    expect(outcome).toEqual({ ok: false, reason: "invalid-credential" });
  });

  it("refuses forged tenant input and requires selection for multiple permitted tenants", async () => {
    const multi = deps({
      authenticateCredential: (async () =>
        credential({
          tenantAuthority: { kind: "bound", tenants: ["customer-42", "customer-43"] },
        })) as never,
    });
    // The caller's reason is the same; the cause is only for the project's Logs.
    expect(
      await authorizeMcpRequest(request({ authorization: `Bearer ${TOKEN}` }), TARGET, multi),
    ).toEqual({
      ok: false,
      reason: "tenant-forbidden",
      refusal: {
        code: "HQ_CLOUD_ACCESS_TENANT_REQUIRED",
        projectId: "env-1",
        credentialId: "cred-1",
        tenantId: null,
      },
    });
    expect(
      await authorizeMcpRequest(
        request({ authorization: `Bearer ${TOKEN}`, "x-hypequery-tenant-id": "customer-44" }),
        TARGET,
        multi,
      ),
    ).toEqual({
      ok: false,
      reason: "tenant-forbidden",
      refusal: {
        code: "HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED",
        projectId: "env-1",
        credentialId: "cred-1",
        tenantId: "customer-44",
      },
    });
    expect(
      await authorizeMcpRequest(
        request({ authorization: `Bearer ${TOKEN}`, "x-hypequery-tenant-id": "bad tenant" }),
        TARGET,
        multi,
      ),
    ).toMatchObject({
      ok: false,
      reason: "tenant-forbidden",
      refusal: { code: "HQ_CLOUD_ACCESS_TENANT_ID_INVALID", tenantId: null },
    });
    const selected = await authorizeMcpRequest(
      request({ authorization: `Bearer ${TOKEN}`, "x-hypequery-tenant-id": "customer-43" }),
      TARGET,
      multi,
    );
    expect(selected.ok && selected.context.tenantId).toBe("customer-43");
  });

  it("refuses a credential without the MCP scope", async () => {
    const outcome = await authorizeMcpRequest(
      request({ authorization: `Bearer ${TOKEN}` }),
      TARGET,
      deps({
        authenticateCredential: (async () => credential({ scopes: ["orders:read"] })) as never,
      }),
    );

    // A credential minted for REST execution is not also an agent's key.
    expect(outcome).toEqual({ ok: false, reason: "missing-scope" });
  });

  it.each([
    ["Bearer not-a-gateway-token", "a token of another shape"],
    ["Basic abc", "another scheme"],
    [`Bearer ${TOKEN}, Bearer ${TOKEN}`, "two credentials at once"],
    ["", "an empty header"],
  ])("refuses %s (%s)", async (authorization) => {
    const authenticateCredential = vi.fn(async () => credential());
    const outcome = await authorizeMcpRequest(
      request({ authorization }),
      TARGET,
      deps({ authenticateCredential: authenticateCredential as never }),
    );

    expect(outcome).toEqual({ ok: false, reason: "invalid-credential" });
    // A malformed credential never reaches the database.
    expect(authenticateCredential).not.toHaveBeenCalled();
  });

  it("never falls back to a session when a credential was offered", async () => {
    const getSession = vi.fn(async () => ({ user: { id: "user-1" } }));
    const outcome = await authorizeMcpRequest(
      request({ authorization: "Bearer wrong" }),
      TARGET,
      deps({ authenticateCredential: (async () => null) as never, getSession }),
    );

    // Otherwise a bad token plus a stale cookie would quietly succeed.
    expect(outcome.ok).toBe(false);
    expect(getSession).not.toHaveBeenCalled();
  });

  it("applies no origin rule to a credential", async () => {
    // An MCP client is not a browser: it sends no Origin and carries no cookie,
    // so there is no cross-site request to forge.
    const outcome = await authorizeMcpRequest(
      request({ authorization: `Bearer ${TOKEN}`, origin: "https://untrusted.example" }),
      TARGET,
      deps(),
    );

    expect(outcome.ok).toBe(true);
  });

  // -- browser sessions ----------------------------------------------------

  it("accepts a same-origin session from the app UI", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://cloud.example.com");
    const outcome = await authorizeMcpRequest(
      request({ origin: "https://cloud.example.com" }),
      TARGET,
      deps(),
    );

    expect(outcome).toEqual({
      ok: true,
      context: {
        // A signed-in operator inherits no roles or scopes from being signed in.
        principal: { subject: "user-1", roles: [], scopes: [] },
        projectId: "env-1",
        actor: { kind: "session", userId: "user-1" },
        // The session's user spends their own per-user MCP limits.
        user: { userId: "user-1" },
      },
    });
    vi.unstubAllEnvs();
  });

  it("accepts the browser fetch metadata the app UI sends", async () => {
    const outcome = await authorizeMcpRequest(
      request({ "sec-fetch-site": "same-origin" }),
      TARGET,
      deps(),
    );

    expect(outcome.ok).toBe(true);
  });

  it.each<[string | undefined, string]>([
    ["https://untrusted.example", "a cross-origin page"],
    [undefined, "no origin at all"],
  ])("refuses a cookie-only request from %s (%s)", async (origin) => {
    const getSession = vi.fn(async () => ({ user: { id: "user-1" } }));
    const outcome = await authorizeMcpRequest(
      request(origin === undefined ? {} : { origin }),
      TARGET,
      deps({ getSession }),
    );

    // The browser attaches the cookie either way, so the origin has to be the
    // thing that decides — and it is checked before the session is read.
    expect(outcome).toEqual({ ok: false, reason: "untrusted-origin" });
    expect(getSession).not.toHaveBeenCalled();
  });

  it("separates a signed-out caller from one who may not see the target", async () => {
    const sameOrigin = { "sec-fetch-site": "same-origin" };

    expect(
      await authorizeMcpRequest(
        request(sameOrigin),
        TARGET,
        deps({
          getSession: async () => null,
        }),
      ),
    ).toEqual({ ok: false, reason: "unauthenticated" });

    expect(
      await authorizeMcpRequest(
        request(sameOrigin),
        TARGET,
        deps({
          resolveAccess: (async () => undefined) as never,
        }),
      ),
    ).toEqual({ ok: false, reason: "unknown-target" });
  });

  // -- end-user tokens -------------------------------------------

  it("acts as the end user behind a minted or customer token, with their tenant and permission set", async () => {
    const authenticateEndUser = vi.fn(async () => ({
      ok: true as const,
      credential: credential({ scopes: [] }),
      principal: { subject: "embed:user-17", roles: ["viewer"], scopes: [] },
      subject: "user-17",
      tenantId: "northwind",
      permissionSet: { id: "set-1", datasets: { orders: { dimensions: "*", measures: "*" } } },
      constraints: [{ filter: "region", operator: "eq", value: "eu" }],
    }));
    for (const token of ["hqemb_v1_token", "eyJhbGciOiJSUzI1NiJ9.e30.sig"]) {
      const outcome = await authorizeMcpRequest(
        request({ authorization: `Bearer ${token}` }),
        TARGET,
        deps({ authenticateEndUser: authenticateEndUser as never }),
      );
      // No mcp:invoke needed: the permission set is the gate.
      expect(outcome).toEqual({
        ok: true,
        context: {
          principal: { subject: "embed:user-17", roles: ["viewer"], scopes: [] },
          projectId: "env-1",
          actor: { kind: "credential", credentialId: "cred-1" },
          tenantId: "northwind",
          endUser: {
            subject: "user-17",
            permissionSetId: "set-1",
            permission: { orders: { dimensions: "*", measures: "*" } },
            constraints: [{ filter: "region", operator: "eq", value: "eu" }],
          },
        },
      });
    }
  });

  it("refuses an end-user token it can't verify, and one whose tenant isn't available", async () => {
    const refused = (reason: "unauthenticated" | "tenant-forbidden" | "not-configured") =>
      authorizeMcpRequest(
        request({ authorization: "Bearer hqemb_v1_token" }),
        TARGET,
        deps({ authenticateEndUser: vi.fn(async () => ({ ok: false as const, reason })) as never }),
      );
    expect(await refused("unauthenticated")).toEqual({ ok: false, reason: "invalid-credential" });
    expect(await refused("not-configured")).toEqual({ ok: false, reason: "invalid-credential" });
    expect(await refused("tenant-forbidden")).toEqual({ ok: false, reason: "tenant-forbidden" });
  });

  it("passes an end-user refusal's cause through for the project's Logs", async () => {
    const refusal = {
      code: "HQ_CLOUD_ACCESS_TOKEN_EXPIRED" as const,
      projectId: "env-1",
      credentialId: "cred-1",
    };
    const outcome = await authorizeMcpRequest(
      request({ authorization: "Bearer hqemb_v1_token" }),
      TARGET,
      deps({
        authenticateEndUser: vi.fn(async () => ({
          ok: false as const,
          reason: "unauthenticated" as const,
          refusal,
        })) as never,
      }),
    );
    expect(outcome).toEqual({ ok: false, reason: "invalid-credential", refusal });
  });

  // -- tenant sign-in tokens ------------------------------------------

  it("resolves a tenant sign-in token to the same end user, through its own authenticator", async () => {
    const authenticateTenantMcp = vi.fn(async () => ({
      ok: true as const,
      credential: credential({ scopes: [] }),
      principal: { subject: "embed:cred-1:auth0|ann", roles: ["analyst"], scopes: [] },
      subject: "auth0|ann",
      tenantId: "northwind",
      permissionSet: { id: "set-1", datasets: { orders: { dimensions: "*", measures: "*" } } },
      constraints: [],
      tenantMcpGrantId: "grant-1",
    }));
    const authenticateEndUser = vi.fn();
    const token = `hqmcu_${"b".repeat(43)}`;
    const sent = request({ authorization: `Bearer ${token}` });
    const outcome = await authorizeMcpRequest(
      sent,
      TARGET,
      deps({
        authenticateTenantMcp: authenticateTenantMcp as never,
        authenticateEndUser: authenticateEndUser as never,
      }),
    );
    expect(authenticateTenantMcp).toHaveBeenCalledWith(token, sent, TARGET);
    expect(authenticateEndUser).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({
      ok: true,
      context: {
        tenantId: "northwind",
        endUser: { subject: "auth0|ann", tenantMcpGrantId: "grant-1" },
      },
    });
    const refused = await authorizeMcpRequest(
      request({ authorization: `Bearer ${token}` }),
      TARGET,
      deps({
        authenticateTenantMcp: vi.fn(async () => ({
          ok: false as const,
          reason: "unauthenticated" as const,
        })) as never,
      }),
    );
    expect(refused).toEqual({ ok: false, reason: "invalid-credential" });
  });

  it("says how a caller without a tenant could get one", async () => {
    const key = await authorizeMcpRequest(
      request({ authorization: `Bearer ${TOKEN}` }),
      TARGET,
      deps({
        authenticateCredential: vi.fn(async () =>
          credential({ tenantAuthority: { kind: "trusted-server" } }),
        ) as never,
      }),
    );
    expect(key).toMatchObject({ ok: true, context: { tenantRemedy: "header" } });
    const internal = await authorizeMcpRequest(
      request({ authorization: `Bearer hqmcp_${"c".repeat(40)}` }),
      TARGET,
      deps({
        authenticateOAuthCredential: vi.fn(async () =>
          credential({ kind: "oauth", userId: "user-1", tenantAuthority: { kind: "internal" } }),
        ) as never,
      }),
    );
    expect(internal).toMatchObject({ ok: true, context: { tenantRemedy: "consent" } });
    if (!internal.ok) throw new Error("expected a principal");
    expect(internal.context.tenantId).toBeUndefined();
  });
});
