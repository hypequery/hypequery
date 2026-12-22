import { describe, expect, it, vi } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { EmbedJwtIssuer } from "@/lib/embed-jwt/store";
import { verifyEmbedToken } from "@/lib/embed-tokens/token";
import type { EmbedSigningKeys } from "@/lib/config/embed-signing-keys";
import { proveCustomerAccess, type ProveDependencies, type ProveInput } from "./prove";

const NOW = new Date("2026-11-01T12:00:00Z");
const TARGET = { project: "acme-analytics", environment: "production" };
const ORIGIN = "https://acme-prod.hypequery.app";
const KEYS: EmbedSigningKeys = {
  currentKeyId: "k1",
  keys: new Map([["k1", new Uint8Array(32).fill(1)]]),
};
const SET_ID = "8e1d3d2f-4c9b-4a7f-8b62-3d5e7f9a1b2c";
const KEY_ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const MANAGED_ID = "1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b";

const deployment = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "db.orders",
      tenant: { kind: "required", field: "tenant_id" },
      dimensions: [
        { name: "status", type: "string", source: { kind: "column", column: "status" } },
      ],
      measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
      filters: [],
      relationships: [],
      endpoint: {
        access: { kind: "public" },
        tenant: { kind: "not-required" },
        path: "/api/analytics/datasets/orders/query",
      },
    },
  ],
} as unknown as ProtocolDeploymentContract;
const active = { deployment, activationRevision: "rev", releaseIdentity: "rel" };

const context = {
  member: { userId: "user-1" },
  cloudOrigin: "https://cloud.hypequery.com",
  projectId: "proj-1",
  endpointSlug: "acme-prod",
  customerOrigin: ORIGIN,
  target: TARGET,
};

const input: ProveInput = {
  tenantId: "northwind",
  origin: "http://localhost:3000",
  permissionSetId: null,
  sampleToken: null,
};

function deps(overrides: Partial<ProveDependencies> = {}): ProveDependencies {
  return {
    readAccess: async () => ({ mode: "minted", credential: { id: KEY_ID } }),
    readTenantRegistration: async () => "automatic",
    readIssuer: async () => null,
    readContract: async () => active,
    listPermissionSets: async () => [{ id: SET_ID, name: "all-datasets", datasets: "*" }],
    findTenant: async () => ({ enabled: true }),
    readCredential: async (credentialId) => ({
      credentialId,
      projectId: "proj-1",
      kind: "server",
      roles: [],
      scopes: [],
      tenantAuthority: { kind: "trusted-server" },
    }),
    checkJwks: async () => ({ keyCount: 1 }),
    keysFor: () => async () => {
      throw new Error("no keys");
    },
    signingKeys: () => KEYS,
    customerGateway: vi.fn(async () =>
      Response.json({ data: [{}, {}, {}], meta: { rowCount: 3 } }),
    ),
    memberGateway: vi.fn(async () =>
      Response.json(
        {
          error: {
            type: "VALIDATION_ERROR",
            message: "A tenant is required for this dataset.",
            details: { category: "tenant-required" },
          },
        },
        { status: 400 },
      ),
    ),
    now: () => NOW,
    ...overrides,
  };
}

describe("Prove it", () => {
  it("queries as one customer on the customer origin, then sees a no-customer call refused", async () => {
    const dependencies = deps();
    const result = await proveCustomerAccess(input, context, dependencies);
    expect(result).toEqual({
      ok: true,
      dataset: "orders",
      tenantId: "northwind",
      tenantFilter: "tenant_id = 'northwind'",
      rowCount: 3,
      origin: "http://localhost:3000",
      via: "minted",
      registered: false,
      noTenant: { status: 400, message: "A tenant is required for this dataset." },
    });
    // Nothing the browser receives carries the token.
    expect(JSON.stringify(result)).not.toContain("hqemb_");

    const [request, path] = vi.mocked(dependencies.customerGateway).mock.calls[0]!;
    expect(request.url).toBe(`${ORIGIN}/api/analytics/datasets/orders/query`);
    expect(request.headers.get("host")).toBe("acme-prod.hypequery.app");
    expect(request.headers.get("origin")).toBe("http://localhost:3000");
    expect(path).toEqual(["api", "analytics", "datasets", "orders", "query"]);
    expect(await request.json()).toEqual({
      dimensions: ["status"],
      measures: ["revenue"],
      limit: 100,
    });
    // A five-minute token for that customer, under the mode's server key.
    const token = request.headers.get("authorization")!.replace(/^Bearer /, "");
    const claims = await verifyEmbedToken(token, TARGET, KEYS, NOW);
    expect(claims).toMatchObject({
      credentialId: KEY_ID,
      tenantId: "northwind",
      permissionSetId: SET_ID,
    });
    expect(claims!.expiresAt.getTime() - NOW.getTime()).toBe(5 * 60 * 1_000);

    // The refusal is the member naming no customer, on the app data path:
    // their principal, not a replayed credential.
    const [member, unscoped, unscopedPath] = vi.mocked(dependencies.memberGateway).mock.calls[0]!;
    expect(member).toEqual({ userId: "user-1" });
    expect(unscopedPath).toEqual(["api", "analytics", "datasets", "orders", "query"]);
    expect(unscoped.url).toBe("https://cloud.hypequery.com/api/analytics/datasets/orders/query");
    expect(unscoped.headers.get("cookie")).toBeNull();
    expect(unscoped.headers.get("authorization")).toBeNull();
    expect(unscoped.headers.get("x-hypequery-tenant-id")).toBeNull();
  });

  it("says a new customer was registered on first use", async () => {
    const result = await proveCustomerAccess(
      input,
      context,
      deps({ findTenant: async () => null }),
    );
    expect(result).toMatchObject({ ok: true, registered: true });
  });

  it("names each precondition a member can get wrong before calling the gateway", async () => {
    const failure = async (
      overrides: Partial<ProveDependencies>,
      override: Partial<ProveInput> = {},
    ) => {
      const dependencies = deps(overrides);
      const result = await proveCustomerAccess({ ...input, ...override }, context, dependencies);
      expect(dependencies.customerGateway).not.toHaveBeenCalled();
      return result.ok ? null : result.failure.code;
    };
    expect(await failure({ readAccess: async () => ({ mode: null, credential: null }) })).toBe(
      "access-not-chosen",
    );
    expect(
      await failure({ readAccess: async () => ({ mode: "internal", credential: null }) }),
    ).toBe("internal-only");
    expect(await failure({ readContract: async () => undefined })).toBe("no-release");
    expect(await failure({ readAccess: async () => ({ mode: "backend", credential: null }) })).toBe(
      "server-key-missing",
    );
    expect(await failure({}, { tenantId: "" })).toBe("tenant-invalid");
    expect(await failure({ listPermissionSets: async () => [] })).toBe("permission-set-missing");
    expect(await failure({}, { permissionSetId: KEY_ID })).toBe("permission-set-missing");
    expect(
      await failure({
        readContract: async () => ({
          ...active,
          deployment: {
            ...deployment,
            datasets: [{ ...deployment.datasets[0]!, tenant: { kind: "not-required" } }],
          } as unknown as ProtocolDeploymentContract,
        }),
      }),
    ).toBe("no-scoped-dataset");
    expect(
      await failure({
        listPermissionSets: async () => [{ id: SET_ID, name: "narrow", datasets: {} }],
      }),
    ).toBe("dataset-not-in-permission-set");
    expect(await failure({ readCredential: async () => null })).toBe("server-key-revoked");
    expect(
      await failure({
        readCredential: async (credentialId) => ({
          credentialId,
          projectId: "proj-1",
          kind: "server",
          roles: [],
          scopes: [],
          tenantAuthority: { kind: "bound", tenants: ["contoso"] },
        }),
      }),
    ).toBe("tenant-not-allowed-by-key");
    expect(await failure({ findTenant: async () => ({ enabled: false }) })).toBe("tenant-disabled");
    expect(
      await failure({ findTenant: async () => null, readTenantRegistration: async () => "listed" }),
    ).toBe("tenant-not-registered");
    expect(await failure({ signingKeys: () => null })).toBe("signing-not-configured");
  });

  it("names a refused origin from the gateway's answer", async () => {
    const result = await proveCustomerAccess(
      input,
      context,
      deps({
        customerGateway: async () =>
          Response.json(
            { error: { code: "HQ_CLOUD_EMBED_ORIGIN_NOT_ALLOWED", message: "no" } },
            { status: 403 },
          ),
      }),
    );
    expect(result).toMatchObject({
      ok: false,
      failure: { code: "origin-not-listed", origin: "http://localhost:3000" },
      message:
        "http://localhost:3000 isn't an allowed origin, so browsers there are refused. Add it in step 3.",
    });
  });

  it("fails loudly when a call naming no customer is answered", async () => {
    const result = await proveCustomerAccess(
      input,
      context,
      deps({ memberGateway: async () => Response.json({ data: [] }) }),
    );
    expect(result).toMatchObject({
      ok: false,
      failure: { code: "no-tenant-answered", dataset: "orders" },
    });
  });

  it.each([
    [
      "no access to the project",
      404,
      { error: { code: "HQ_CLOUD_GATEWAY_NOT_FOUND", message: "No." } },
    ],
    [
      "executor down",
      503,
      { error: { message: "Busy.", details: { category: "executor-unavailable" } } },
    ],
    ["unreadable", 500, null],
  ])("doesn't count a refusal for another reason (%s) as proof", async (_name, status, body) => {
    const result = await proveCustomerAccess(
      input,
      context,
      deps({
        memberGateway: async () =>
          body === null ? new Response("oops", { status }) : Response.json(body, { status }),
      }),
    );
    expect(result).toMatchObject({
      ok: false,
      failure: { code: "no-tenant-unverified", dataset: "orders", status },
    });
  });

  describe("with customer JWTs", () => {
    const issuer: EmbedJwtIssuer = {
      id: "issuer-1",
      projectId: "proj-1",
      credentialId: MANAGED_ID,
      issuer: "https://acme.us.auth0.com/",
      audience: "https://api.acme.com",
      jwksUri: "https://acme.us.auth0.com/.well-known/jwks.json",
      algorithms: ["RS256"],
      subjectClaim: "sub",
      tenantClaim: "org_id",
      permissionSetClaim: null,
      defaultPermissionSetId: SET_ID,
      constraintsClaim: null,
      maxTokenLifetimeSeconds: 3_600,
      revision: 1,
      updatedAt: NOW,
    };
    const jwt = deps({
      readAccess: async () => ({ mode: "jwt", credential: null }),
      readIssuer: async () => issuer,
    });

    it("mints under the issuer's credential when no token is pasted", async () => {
      const dependencies = { ...jwt, customerGateway: vi.fn(jwt.customerGateway) };
      expect(await proveCustomerAccess(input, context, dependencies)).toMatchObject({
        ok: true,
        via: "minted",
      });
      const [request] = dependencies.customerGateway.mock.calls[0]!;
      const token = request.headers.get("authorization")!.replace(/^Bearer /, "");
      expect((await verifyEmbedToken(token, TARGET, KEYS, NOW))?.credentialId).toBe(MANAGED_ID);
    });

    it("names an unreachable key set", async () => {
      const result = await proveCustomerAccess(input, context, {
        ...jwt,
        checkJwks: async () => {
          throw new Error("ENOTFOUND");
        },
      });
      expect(result).toMatchObject({
        ok: false,
        failure: { code: "jwks-unreachable", jwksUri: issuer.jwksUri },
      });
    });

    it("sends the member's own token once it checks out, reading the customer from it", async () => {
      const { publicKey, privateKey } = await generateKeyPair("RS256");
      const jwk = { ...(await exportJWK(publicKey)), kid: "k", alg: "RS256" };
      const sign = (claims: Record<string, unknown>, key = privateKey) =>
        new SignJWT({ org_id: "contoso", ...claims })
          .setProtectedHeader({ alg: "RS256", kid: "k" })
          .setIssuer(issuer.issuer)
          .setAudience(issuer.audience)
          .setSubject("user-1")
          .setIssuedAt(Math.floor(NOW.getTime() / 1_000))
          .setExpirationTime(Math.floor(NOW.getTime() / 1_000) + 600)
          .sign(key);
      const withKeys = {
        ...jwt,
        keysFor: () => createLocalJWKSet({ keys: [jwk] }),
        customerGateway: vi.fn(jwt.customerGateway),
      };
      const sampleToken = await sign({});
      const result = await proveCustomerAccess({ ...input, sampleToken }, context, withKeys);
      expect(result).toMatchObject({ ok: true, via: "your-token", tenantId: "contoso" });
      expect(withKeys.customerGateway.mock.calls[0]![0].headers.get("authorization")).toBe(
        `Bearer ${sampleToken}`,
      );

      const missing = await proveCustomerAccess(
        { ...input, sampleToken: await sign({ org_id: undefined }) },
        context,
        withKeys,
      );
      expect(missing).toMatchObject({
        ok: false,
        failure: { code: "tenant-claim-missing", claim: "org_id" },
      });

      const other = (await generateKeyPair("RS256")).privateKey;
      const forged = await proveCustomerAccess(
        { ...input, sampleToken: await sign({}, other) },
        context,
        withKeys,
      );
      expect(forged).toMatchObject({ ok: false, failure: { code: "signature-invalid" } });
    });

    it("queries with the permission set the pasted token carries, not the member's choice", async () => {
      const { publicKey, privateKey } = await generateKeyPair("RS256");
      const jwk = { ...(await exportJWK(publicKey)), kid: "k", alg: "RS256" };
      const prove = async (claims: Record<string, unknown>) => {
        const sampleToken = await new SignJWT({ org_id: "contoso", ...claims })
          .setProtectedHeader({ alg: "RS256", kid: "k" })
          .setIssuer(issuer.issuer)
          .setAudience(issuer.audience)
          .setSubject("user-1")
          .setIssuedAt(Math.floor(NOW.getTime() / 1_000))
          .setExpirationTime(Math.floor(NOW.getTime() / 1_000) + 600)
          .sign(privateKey);
        const customerGateway = vi.fn(deps().customerGateway);
        const result = await proveCustomerAccess(
          { ...input, sampleToken, permissionSetId: "chosen" },
          context,
          {
            ...jwt,
            readIssuer: async () => ({ ...issuer, permissionSetClaim: "access" }),
            keysFor: () => createLocalJWKSet({ keys: [jwk] }),
            listPermissionSets: async () => [
              { id: "chosen", name: "chosen", datasets: "*" },
              {
                id: SET_ID,
                name: "default",
                datasets: { orders: { dimensions: ["status"], measures: [] } },
              },
              {
                id: "revenue",
                name: "revenue-only",
                datasets: { orders: { dimensions: [], measures: ["revenue"] } },
              },
            ],
            customerGateway,
          },
        );
        const request = customerGateway.mock.calls[0]?.[0];
        return { result, body: request ? await request.json() : null };
      };

      expect((await prove({ access: "revenue-only" })).body).toEqual({
        measures: ["revenue"],
        limit: 100,
      });
      // No claim: the issuer's default.
      expect((await prove({})).body).toEqual({ dimensions: ["status"], limit: 100 });
      expect(await prove({ access: "vip" })).toMatchObject({
        result: { ok: false, failure: { code: "permission-set-unknown", name: "vip" } },
        body: null,
      });
    });
  });
});
