import { and, eq } from "drizzle-orm";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Customer-issued end-user JWTs, end to end against a real
 * Postgres. The customer's key set is local instead of fetched; everything
 * else (issuer lookup, credential, tenant registry, permission set, request
 * log) is real.
 */

const keyPair = await generateKeyPair("RS256");
const jwks = { keys: [{ ...(await exportJWK(keyPair.publicKey)), kid: "k1", alg: "RS256" }] };

const mocks = vi.hoisted(() => ({
  dispatchDatasetRequest: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/gateway/dataset-dispatch", () => ({
  dispatchDatasetRequest: mocks.dispatchDatasetRequest,
}));
vi.mock("@/lib/embed-jwt/jwks", () => ({
  embedJwksCache: () => createLocalJWKSet(jwks),
  checkJwks: async () => ({ keyCount: 1 }),
}));

import { POST } from "@/app/api/gateway/[project]/execute/[...path]/route";
import { db } from "@/db";
import { auditEvents, gatewayCredentials } from "@/db/schema";
import { createEmbedPermissionSet, createEmbedTenant } from "@/lib/embed-access/store";
import { deleteEmbedJwtIssuer, saveEmbedJwtIssuer } from "@/lib/embed-jwt/store";
import {
  authenticateGatewayCredential,
  createGatewayCredential,
  listGatewayCredentials,
  revokeGatewayCredential,
} from "@/lib/gateway-credentials/store";
import {
  purgeIsolationRows,
  seedOrganisation,
  type SeededProject,
  type SeededOrganisation,
} from "./fixtures";

const DATASET_PATH = ["api", "analytics", "datasets", "orders", "query"];
const ISSUER = "https://acme.eu.auth0.com/";
const AUDIENCE = "https://api.acme.example";

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let credentialId: string;

const limits = { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 };

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
  const credential = await createGatewayCredential({
    projectId: acme.production.id,
    createdByUserId: acme.ownerId,
    label: "idp tokens",
    roles: ["analyst"],
    scopes: [],
    tenantAuthority: { kind: "bound", tenants: ["northwind"] },
  });
  credentialId = credential.id;
  await createEmbedTenant(acme.production.id, {
    tenantKey: "northwind",
    displayName: "Northwind",
    enabled: true,
  });
  const set = await createEmbedPermissionSet(acme.production.id, {
    name: "shipper",
    label: "Shipper",
    datasets: { orders: { dimensions: "*", measures: "*" } },
    starterPrompts: [],
    allowExport: false,
    showQuery: true,
    modelTier: "standard",
    limits,
  });
  await saveEmbedJwtIssuer(
    acme.production.id,
    {
      credentialId,
      roles: [],
      scopes: [],
      issuer: ISSUER,
      audience: AUDIENCE,
      jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
      algorithms: ["RS256"],
      subjectClaim: "sub",
      tenantClaim: "org_id",
      permissionSetClaim: null,
      defaultPermissionSetId: set.id,
      constraintsClaim: null,
      maxTokenLifetimeSeconds: 3_600,
    },
    acme.ownerId,
  );
});

afterAll(async () => {
  await purgeIsolationRows();
});

beforeEach(() => {
  mocks.dispatchDatasetRequest.mockReset();
  mocks.dispatchDatasetRequest.mockImplementation(async () => Response.json({ data: [] }));
  mocks.getSession.mockResolvedValue(null);
});

function jwt(claims: Record<string, unknown> = {}, audience = AUDIENCE) {
  return new SignJWT({ org_id: "northwind", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER)
    .setAudience(audience)
    .setSubject("auth0|user-17")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(keyPair.privateKey);
}

function call(project: SeededProject, token: string) {
  return POST(
    new Request(
      `https://app.hypequery.test/api/gateway/${project.protocolName}/execute/${DATASET_PATH.join("/")}`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ measures: ["revenue"] }),
      },
    ),
    {
      params: Promise.resolve({
        project: project.protocolName,
        path: DATASET_PATH,
      }),
    },
  );
}

describe("customer JWTs (real Postgres)", () => {
  it("runs as the end user under the issuer's credential, tenant and permission set", async () => {
    const response = await call(acme.production, await jwt());
    expect(response.status).toBe(200);
    const sent = mocks.dispatchDatasetRequest.mock.calls[0]?.[0] as {
      principal: { subject: string; roles: readonly string[] };
      tenantId: string;
      fieldVisibility: { kind: string; datasets: object };
    };
    expect(sent.principal).toEqual({
      subject: `embed:${credentialId}:auth0|user-17`,
      roles: ["analyst"],
      scopes: [],
    });
    expect(sent.tenantId).toBe("northwind");
    expect(sent.fieldVisibility.kind).toBe("hypequery-field-visibility");
    expect(Object.keys(sent.fieldVisibility.datasets)).toEqual(["orders"]);
  });

  it("refuses a token for another audience, and at a target with no issuer", async () => {
    expect((await call(acme.production, await jwt({}, "https://other.example"))).status).toBe(401);
    expect((await call(globex.production, await jwt())).status).toBe(401);
    expect((await call(acme.staging, await jwt())).status).toBe(401);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("refuses a tenant the issuer's credential may not serve, or one not registered", async () => {
    expect((await call(acme.production, await jwt({ org_id: "contoso" }))).status).toBe(403);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("follows the credential's revocation and the issuer's removal on the next request", async () => {
    const token = await jwt();
    await db
      .update(gatewayCredentials)
      .set({ revokedAt: new Date() })
      .where(eq(gatewayCredentials.id, credentialId));
    try {
      expect((await call(acme.production, token)).status).toBe(401);
    } finally {
      await db
        .update(gatewayCredentials)
        .set({ revokedAt: null })
        .where(eq(gatewayCredentials.id, credentialId));
    }
    expect((await call(acme.production, token)).status).toBe(200);
    await deleteEmbedJwtIssuer(acme.production.id, acme.ownerId);
    expect((await call(acme.production, token)).status).toBe(401);
  });

  it("refuses to configure an issuer under another project's credential", async () => {
    await expect(
      saveEmbedJwtIssuer(
        globex.production.id,
        {
          credentialId,
          roles: [],
          scopes: [],
          issuer: ISSUER,
          audience: AUDIENCE,
          jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
          algorithms: ["RS256"],
          subjectClaim: "sub",
          tenantClaim: "org_id",
          permissionSetClaim: "set",
          defaultPermissionSetId: null,
          constraintsClaim: null,
          maxTokenLifetimeSeconds: 3_600,
        },
        globex.ownerId,
      ),
    ).rejects.toThrow();
  });
});

describe("the credential the app keeps for an issuer (real Postgres)", () => {
  const settings = (permissionSetId: string) => ({
    issuer: ISSUER,
    audience: AUDIENCE,
    jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
    algorithms: ["RS256" as const],
    subjectClaim: "sub",
    tenantClaim: "org_id",
    permissionSetClaim: null,
    defaultPermissionSetId: permissionSetId,
    constraintsClaim: null,
    maxTokenLifetimeSeconds: 3_600,
  });
  const credentialRow = async (id: string) =>
    (await db.select().from(gatewayCredentials).where(eq(gatewayCredentials.id, id)))[0]!;

  it("lives exactly as long as its issuer, hidden from Keys and unusable as a bearer key", async () => {
    const project = acme.staging;
    const set = await createEmbedPermissionSet(project.id, {
      name: "shipper",
      label: "Shipper",
      datasets: { orders: { dimensions: "*", measures: "*" } },
      starterPrompts: [],
      allowExport: false,
      showQuery: true,
      modelTier: "standard",
      limits,
    });
    const created = await saveEmbedJwtIssuer(
      project.id,
      { credentialId: null, roles: ["analyst"], scopes: [], ...settings(set.id) },
      acme.ownerId,
    );
    if (typeof created !== "object" || created === null) throw new Error("not saved");
    const managed = await credentialRow(created.credentialId);
    expect(managed).toMatchObject({
      managedBy: "jwt-issuer",
      kind: "server",
      roles: ["analyst"],
      tenantAuthority: { kind: "trusted-server" },
      revokedAt: null,
    });
    expect(managed.expiresAt.getUTCFullYear()).toBe(9999);
    // Not on the Keys page, and not revocable from it.
    expect((await listGatewayCredentials(project.id)).map((key) => key.id)).not.toContain(
      managed.id,
    );
    expect(await revokeGatewayCredential(project.id, managed.id)).toBe(false);

    // Sign-ins act under it; a newly seen tenant registers on first use.
    expect((await call(project, await jwt())).status).toBe(200);
    const sent = mocks.dispatchDatasetRequest.mock.calls.at(-1)?.[0] as {
      principal: { roles: readonly string[] };
    };
    expect(sent.principal.roles).toEqual(["analyst"]);

    // Editing keeps the same credential with the new access.
    const edited = await saveEmbedJwtIssuer(
      project.id,
      {
        credentialId: null,
        roles: ["viewer"],
        scopes: ["orders:read"],
        ...settings(set.id),
        expectedRevision: created.revision,
      },
      acme.ownerId,
    );
    if (typeof edited !== "object" || edited === null) throw new Error("not saved");
    expect(edited.credentialId).toBe(managed.id);
    expect(await credentialRow(managed.id)).toMatchObject({
      roles: ["viewer"],
      scopes: ["orders:read"],
    });

    // Switching to a member's key revokes it.
    const memberKey = await createGatewayCredential({
      projectId: project.id,
      createdByUserId: acme.ownerId,
      label: "Backend",
      roles: [],
      scopes: [],
    });
    const switched = await saveEmbedJwtIssuer(
      project.id,
      {
        credentialId: memberKey.id,
        roles: [],
        scopes: [],
        ...settings(set.id),
        expectedRevision: edited.revision,
      },
      acme.ownerId,
    );
    if (typeof switched !== "object" || switched === null) throw new Error("not saved");
    expect((await credentialRow(managed.id)).revokedAt).not.toBeNull();

    // Back to a managed one, then removing the issuer revokes that too, audited.
    const back = await saveEmbedJwtIssuer(
      project.id,
      {
        credentialId: null,
        roles: [],
        scopes: [],
        ...settings(set.id),
        expectedRevision: switched.revision,
      },
      acme.ownerId,
    );
    if (typeof back !== "object" || back === null) throw new Error("not saved");
    expect(back.credentialId).not.toBe(managed.id);
    expect(await deleteEmbedJwtIssuer(project.id, acme.ownerId)).toBe(true);
    expect((await credentialRow(back.credentialId)).revokedAt).not.toBeNull();
    expect((await credentialRow(memberKey.id)).revokedAt).toBeNull();
    const revocations = await db
      .select()
      .from(auditEvents)
      .where(
        and(eq(auditEvents.targetId, back.credentialId), eq(auditEvents.action, "api_key.revoked")),
      );
    expect(revocations).toHaveLength(1);
    expect((await call(project, await jwt())).status).toBe(401);
  });

  it("never authenticates a managed credential's own token", async () => {
    const managed = await createGatewayCredential({
      projectId: acme.production.id,
      createdByUserId: acme.ownerId,
      label: "Customer sign-in",
      roles: [],
      scopes: [],
      managedBy: "jwt-issuer",
    });
    expect(await authenticateGatewayCredential(managed.token, acme.production.target)).toBeNull();
  });
});
