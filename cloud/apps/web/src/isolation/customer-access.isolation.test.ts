import { eq } from "drizzle-orm";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";

/**
 * Customer access end to end against a real Postgres. The recorded
 * mode, its server key, the issuer's credential the app keeps, the tenant
 * registry, origins and both gateway paths are real; the executor is stubbed
 * to enforce the tenant the way the data plane does, and the live release
 * scopes `orders` by `tenant_id`.
 */

const keyPair = await generateKeyPair("RS256");
const jwks = { keys: [{ ...(await exportJWK(keyPair.publicKey)), kid: "k1", alg: "RS256" }] };

const mocks = vi.hoisted(() => ({
  dispatchDatasetRequest: vi.fn(),
  getSession: vi.fn(),
  jwksReachable: true,
}));

vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/gateway/dataset-dispatch", () => ({
  dispatchDatasetRequest: mocks.dispatchDatasetRequest,
}));
vi.mock("@/lib/embed-jwt/jwks", () => ({
  embedJwksCache: () => createLocalJWKSet(jwks),
  checkJwks: async () => {
    if (!mocks.jwksReachable) throw new Error("ENOTFOUND");
    return { keyCount: 1 };
  },
}));
// The fixtures publish `orders` unscoped; here the live release scopes it.
vi.mock("@/lib/control-plane/active-contract", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/control-plane/active-contract")>();
  const scope = (deployment: ProtocolDeploymentContractAnyVersion) =>
    ({
      ...deployment,
      datasets: deployment.datasets.map((dataset) => ({
        ...dataset,
        tenant: { kind: "required", field: "tenant_id" },
      })),
    }) as unknown as ProtocolDeploymentContractAnyVersion;
  return {
    ...actual,
    readActiveDeploymentContract: async (
      ...args: Parameters<typeof actual.readActiveDeploymentContract>
    ) => {
      const active = await actual.readActiveDeploymentContract(...args);
      return active ? { ...active, deployment: scope(active.deployment) } : active;
    },
  };
});

import { db } from "@/db";
import { embedTenants } from "@/db/schema";
import { proveCustomerAccess, type ProveInput } from "@/lib/customer-access/prove";
import { proveDependencies } from "@/lib/customer-gateway/prove-dependencies";
import { readCustomerAccess, saveCustomerAccessMode } from "@/lib/customer-access/store";
import { createEmbedPermissionSet, createEmbedTenant } from "@/lib/embed-access/store";
import { saveEmbedJwtIssuer } from "@/lib/embed-jwt/store";
import { allowedOrigins } from "@/lib/embed-settings/allowed-origins";
import { readEmbedSettings, saveAllowedOrigins } from "@/lib/embed-settings/store";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { createGatewayCredential, revokeGatewayCredential } from "@/lib/gateway-credentials/store";
import {
  purgeIsolationRows,
  seedOrganisation,
  type SeededProject,
  type SeededOrganisation,
} from "./fixtures";

const ISSUER = "https://acme.eu.auth0.com/";
const AUDIENCE = "https://api.acme.example";
const APP = "https://app.acme.test";

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let globexKeyId: string;

function context(project: SeededProject) {
  return {
    // The member proving it: the no-customer call runs as them on the data path.
    member: { userId: acme.ownerId },
    cloudOrigin: "http://localhost:3000",
    projectId: project.id,
    endpointSlug: project.endpointSlug,
    customerOrigin: customerEndpointOrigin(project.endpointSlug),
    target: project.target,
  };
}

const input = (overrides: Partial<ProveInput> = {}): ProveInput => ({
  tenantId: "northwind",
  origin: APP,
  permissionSetId: null,
  sampleToken: null,
  ...overrides,
});

async function setOrigins(
  project: SeededProject,
  origins: readonly string[],
  registration?: "automatic" | "listed",
) {
  const { revision } = await readEmbedSettings(project.id);
  if ((await saveAllowedOrigins(project.id, origins, revision, registration)) === "stale") {
    throw new Error("embed settings changed during the test");
  }
  allowedOrigins.clear();
}

function dispatched() {
  return mocks.dispatchDatasetRequest.mock.calls.map(
    ([call]) => call as { tenantId: string | undefined; principal: { subject: string } | null },
  );
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
  const limits = { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 };
  for (const project of [acme.production, acme.staging, globex.production]) {
    await createEmbedPermissionSet(project.id, {
      name: "all-datasets",
      label: "All datasets",
      datasets: "*",
      starterPrompts: [],
      allowExport: false,
      showQuery: true,
      modelTier: "standard",
      limits,
    });
  }
  await createEmbedTenant(acme.production.id, {
    tenantKey: "northwind",
    displayName: "Northwind",
    enabled: true,
  });
  globexKeyId = (
    await createGatewayCredential({
      projectId: globex.production.id,
      createdByUserId: globex.ownerId,
      label: "globex backend",
      roles: [],
      scopes: [],
    })
  ).id;
  await setOrigins(acme.production, [APP]);
});

afterAll(async () => {
  await purgeIsolationRows();
});

beforeEach(() => {
  mocks.jwksReachable = true;
  mocks.getSession.mockReset();
  mocks.getSession.mockResolvedValue({ user: { id: acme.ownerId } });
  mocks.dispatchDatasetRequest.mockReset();
  // The data plane's rule for a scoped dataset: no tenant, no rows.
  mocks.dispatchDatasetRequest.mockImplementation(async ({ tenantId }) =>
    tenantId === undefined
      ? Response.json(
          {
            error: {
              type: "VALIDATION_ERROR",
              message: "A tenant is required for this dataset.",
              details: { category: "tenant-required", code: "HQ_SEMANTIC_TENANT_REQUIRED" },
            },
          },
          { status: 400 },
        )
      : Response.json({ data: [{ status: "paid" }, { status: "open" }], meta: { rowCount: 2 } }),
  );
});

describe("Customer access (real Postgres)", () => {
  it("records the mode per project", async () => {
    expect((await readCustomerAccess(acme.staging.id)).mode).toBeNull();
    await saveCustomerAccessMode(acme.staging.id, { mode: "jwt", userId: acme.ownerId });
    const recorded = await readCustomerAccess(acme.staging.id);
    expect(recorded).toMatchObject({ mode: "jwt", completedByUserId: acme.ownerId });
    expect(recorded.completedAt).toBeInstanceOf(Date);
    // The old internal-only skip reads as nothing chosen.
    await saveCustomerAccessMode(acme.staging.id, { mode: "internal", userId: acme.ownerId });
    expect(await readCustomerAccess(acme.staging.id)).toMatchObject({
      mode: null,
      completedAt: null,
      completedByUserId: null,
    });
    // Recording a mode leaves the origins' revision guard alone.
    expect((await readEmbedSettings(acme.staging.id)).allowedOrigins).toEqual([]);
    // Nothing reaches a sibling project or another organisation.
    expect((await readCustomerAccess(acme.production.id)).mode).toBeNull();
    expect((await readCustomerAccess(globex.production.id)).mode).toBeNull();
  });

  it("never joins a key from another project", async () => {
    await saveCustomerAccessMode(acme.staging.id, {
      mode: "backend",
      userId: acme.ownerId,
      credentialId: globexKeyId,
    });
    expect((await readCustomerAccess(acme.staging.id)).credential).toBeNull();
    const result = await proveCustomerAccess(input(), context(acme.staging), proveDependencies());
    expect(result).toMatchObject({ ok: false, failure: { code: "server-key-missing" } });
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("uses the newest live key from Keys that may name any customer", async () => {
    const key = async (
      label: string,
      tenantAuthority: NonNullable<
        Parameters<typeof createGatewayCredential>[0]["tenantAuthority"]
      >,
    ) =>
      (
        await createGatewayCredential({
          projectId: acme.staging.id,
          createdByUserId: acme.ownerId,
          label,
          roles: [],
          scopes: [],
          tenantAuthority,
        })
      ).id;
    const used = async () => (await readCustomerAccess(acme.staging.id)).credential;
    await saveCustomerAccessMode(acme.staging.id, { mode: "backend", userId: acme.ownerId });

    // A key limited to some customers can't name the one being tested.
    await key("one customer", { kind: "bound", tenants: ["northwind"] });
    expect(await used()).toBeNull();

    const first = await key("first", { kind: "trusted-server" });
    expect(await used()).toMatchObject({ id: first, active: true });
    const second = await key("second", { kind: "trusted-server" });
    expect(await used()).toMatchObject({ id: second });

    // A recorded key keeps its place while it's live, then the next one takes over.
    await saveCustomerAccessMode(acme.staging.id, {
      mode: "backend",
      userId: acme.ownerId,
      credentialId: first,
    });
    expect(await used()).toMatchObject({ id: first });
    await revokeGatewayCredential(acme.staging.id, first);
    expect(await used()).toMatchObject({ id: second, active: true });
    await revokeGatewayCredential(acme.staging.id, second);
    expect(await used()).toMatchObject({ id: first, active: false });

    // Customers' own tokens need no server key.
    await saveCustomerAccessMode(acme.staging.id, { mode: "jwt", userId: acme.ownerId });
    await key("third", { kind: "trusted-server" });
    expect(await used()).toMatchObject({ id: first });
  });

  describe("with customer JWTs and the credential the app keeps", () => {
    beforeAll(async () => {
      const [set] = await db.query.embedPermissionSets.findMany({
        where: (table, { eq: equals }) => equals(table.projectId, acme.production.id),
      });
      await saveEmbedJwtIssuer(
        acme.production.id,
        {
          credentialId: null,
          roles: [],
          scopes: [],
          issuer: ISSUER,
          audience: AUDIENCE,
          jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
          algorithms: ["RS256"],
          subjectClaim: "sub",
          tenantClaim: "org_id",
          permissionSetClaim: null,
          defaultPermissionSetId: set!.id,
          constraintsClaim: null,
          maxTokenLifetimeSeconds: 3_600,
        },
        acme.ownerId,
      );
      await saveCustomerAccessMode(acme.production.id, { mode: "jwt", userId: acme.ownerId });
    });

    it("reaches a verified tenant-scoped query, and a no-customer call is refused", async () => {
      const result = await proveCustomerAccess(
        input(),
        context(acme.production),
        proveDependencies(),
      );
      expect(result).toMatchObject({
        ok: true,
        dataset: "orders",
        tenantId: "northwind",
        tenantFilter: "tenant_id = 'northwind'",
        rowCount: 2,
        origin: APP,
        via: "minted",
        noTenant: { status: 400, message: "A tenant is required for this dataset." },
      });
      const [scoped, unscoped] = dispatched();
      expect(scoped?.tenantId).toBe("northwind");
      // Under the issuer's credential, as the prove-it end user.
      expect(scoped?.principal?.subject).toMatch(/^embed:[0-9a-f-]{36}:hypequery-prove-it$/);
      expect(unscoped?.tenantId).toBeUndefined();
      expect(unscoped?.principal?.subject).toBe(acme.ownerId);
      // As the member's principal: no session is looked up or replayed.
      expect(mocks.getSession).not.toHaveBeenCalled();
    });

    it("sends the member's own token, and names a missing claim before calling", async () => {
      const sign = (claims: Record<string, unknown>) =>
        new SignJWT({ org_id: "northwind", ...claims })
          .setProtectedHeader({ alg: "RS256", kid: "k1" })
          .setIssuer(ISSUER)
          .setAudience(AUDIENCE)
          .setSubject("user-17")
          .setIssuedAt()
          .setExpirationTime("10m")
          .sign(keyPair.privateKey);
      const ok = await proveCustomerAccess(
        input({ tenantId: null, sampleToken: await sign({}) }),
        context(acme.production),
        proveDependencies(),
      );
      expect(ok).toMatchObject({ ok: true, via: "your-token", tenantId: "northwind" });
      expect(dispatched()[0]?.principal?.subject).toMatch(/:user-17$/);

      mocks.dispatchDatasetRequest.mockClear();
      const missing = await proveCustomerAccess(
        input({ tenantId: null, sampleToken: await sign({ org_id: undefined }) }),
        context(acme.production),
        proveDependencies(),
      );
      expect(missing).toMatchObject({
        ok: false,
        failure: { code: "tenant-claim-missing", claim: "org_id" },
      });
      expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
    });

    it("names an unreachable key set and an unlisted origin", async () => {
      mocks.jwksReachable = false;
      expect(
        await proveCustomerAccess(input(), context(acme.production), proveDependencies()),
      ).toMatchObject({ ok: false, failure: { code: "jwks-unreachable" } });
      mocks.jwksReachable = true;

      const refused = await proveCustomerAccess(
        input({ origin: "https://evil.example" }),
        context(acme.production),
        proveDependencies(),
      );
      expect(refused).toMatchObject({
        ok: false,
        failure: { code: "origin-not-listed", origin: "https://evil.example" },
      });
      expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
    });

    it("registers a new customer on first use, but not when only registered ones are accepted", async () => {
      await setOrigins(acme.production, [APP], "listed");
      const listed = await proveCustomerAccess(
        input({ tenantId: "contoso" }),
        context(acme.production),
        proveDependencies(),
      );
      expect(listed).toMatchObject({
        ok: false,
        failure: { code: "tenant-not-registered", tenantId: "contoso" },
      });
      const tenants = () =>
        db
          .select({ key: embedTenants.tenantKey })
          .from(embedTenants)
          .where(eq(embedTenants.projectId, acme.production.id));
      expect((await tenants()).map((row) => row.key)).not.toContain("contoso");

      await setOrigins(acme.production, [APP], "automatic");
      const automatic = await proveCustomerAccess(
        input({ tenantId: "contoso" }),
        context(acme.production),
        proveDependencies(),
      );
      expect(automatic).toMatchObject({ ok: true, registered: true, tenantId: "contoso" });
      expect((await tenants()).map((row) => row.key)).toContain("contoso");
    });
  });

  it("proves minted tokens under the step's server key, and names a revoked one", async () => {
    const key = await createGatewayCredential({
      projectId: acme.other.id,
      createdByUserId: acme.ownerId,
      label: "Token minting (Customers)",
      roles: [],
      scopes: [],
    });
    await createEmbedPermissionSet(acme.other.id, {
      name: "all-datasets",
      label: "All datasets",
      datasets: "*",
      starterPrompts: [],
      allowExport: false,
      showQuery: true,
      modelTier: "standard",
      limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
    });
    await saveCustomerAccessMode(acme.other.id, {
      mode: "minted",
      userId: acme.ownerId,
      credentialId: key.id,
    });
    const proved = await proveCustomerAccess(
      input({ origin: null }),
      context(acme.other),
      proveDependencies(),
    );
    expect(proved).toMatchObject({ ok: true, origin: null, registered: true });
    expect(dispatched()[0]?.principal?.subject).toBe(`embed:${key.id}:hypequery-prove-it`);

    await revokeGatewayCredential(acme.other.id, key.id);
    expect(
      await proveCustomerAccess(input({ origin: null }), context(acme.other), proveDependencies()),
    ).toMatchObject({ ok: false, failure: { code: "server-key-revoked" } });
  });
});
