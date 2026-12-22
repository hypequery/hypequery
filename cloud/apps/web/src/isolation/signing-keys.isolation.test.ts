import { createPrivateKey, type KeyObject } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Managed signing keys (decision 0019 §15) end to end against a real
 * Postgres. A token signed with a project's key queries as the tenant it
 * names, under the key's own credential; another project can't use it; a
 * revoked key's tokens are refused on the next call; and a project with its
 * own issuer accepts both kinds of token.
 */

const mocks = vi.hoisted(() => ({
  dispatchDatasetRequest: vi.fn(),
  getSession: vi.fn(),
}));

const idp = await generateKeyPair("RS256");
const idpJwks = { keys: [{ ...(await exportJWK(idp.publicKey)), kid: "idp-1", alg: "RS256" }] };

vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/gateway/dataset-dispatch", () => ({
  dispatchDatasetRequest: mocks.dispatchDatasetRequest,
}));
vi.mock("@/lib/embed-jwt/jwks", () => ({
  embedJwksCache: () => createLocalJWKSet(idpJwks),
  checkJwks: async () => ({ keyCount: 1 }),
}));

import { POST } from "@/app/api/gateway/[project]/execute/[...path]/route";
import { db } from "@/db";
import { auditEvents, gatewayCredentials, projectSigningKeys } from "@/db/schema";
import { createEmbedPermissionSet, createEmbedTenant } from "@/lib/embed-access/store";
import { saveEmbedJwtIssuer } from "@/lib/embed-jwt/store";
import { listGatewayCredentials } from "@/lib/gateway-credentials/store";
import {
  createSigningKey,
  listSigningKeys,
  MAX_ACTIVE_SIGNING_KEYS,
  revokeSigningKey,
} from "@/lib/signing-keys/store";
import { signingKeyAudience } from "@/lib/signing-keys/verify";
import {
  purgeIsolationRows,
  seedOrganisation,
  type SeededOrganisation,
  type SeededProject,
} from "./fixtures";

const DATASET_PATH = ["api", "analytics", "datasets", "orders", "query"];
const limits = { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 };

type Created = Exclude<Awaited<ReturnType<typeof createSigningKey>>, "limit">;

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let acmeKey: Created;
let acmeSigner: KeyObject;

async function permissionSet(project: SeededProject) {
  return createEmbedPermissionSet(project.id, {
    name: "shipper",
    label: "Shipper",
    datasets: { orders: { dimensions: "*", measures: "*" } },
    starterPrompts: [],
    allowExport: false,
    showQuery: true,
    modelTier: "standard",
    limits,
  });
}

async function newKey(project: SeededProject, ownerId: string, label = "Production") {
  const created = await createSigningKey({
    projectId: project.id,
    label,
    roles: ["analyst"],
    scopes: [],
    actorUserId: ownerId,
  });
  if (created === "limit") throw new Error("limit");
  return created;
}

function signerOf(created: Created) {
  return createPrivateKey({ key: created.privateJwk, format: "jwk" });
}

function token(
  created: Created,
  signer: KeyObject,
  project: SeededProject,
  claims: Record<string, unknown> = {},
) {
  const now = Math.floor(Date.now() / 1_000);
  return new SignJWT({ tenant: "northwind", permission_set: "shipper", ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: created.key.kid })
    .setAudience(signingKeyAudience(project.protocolName))
    .setSubject("user-17")
    .setIssuedAt(now)
    .setExpirationTime(now + 600)
    .sign(signer);
}

function call(project: SeededProject, bearer: string, headers: Record<string, string> = {}) {
  return POST(
    new Request(
      `https://app.hypequery.test/api/gateway/${project.protocolName}/execute/${DATASET_PATH.join("/")}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bearer}`,
          ...headers,
        },
        body: JSON.stringify({ measures: ["revenue"] }),
      },
    ),
    { params: Promise.resolve({ project: project.protocolName, path: DATASET_PATH }) },
  );
}

function dispatched() {
  return mocks.dispatchDatasetRequest.mock.calls.at(-1)?.[0] as {
    principal: { subject: string; roles: readonly string[] };
    tenantId: string;
  };
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
  for (const [project, tenants] of [
    [acme.production, ["northwind", "contoso"]],
    [globex.production, ["northwind"]],
  ] as const) {
    await permissionSet(project);
    for (const tenantKey of tenants) {
      await createEmbedTenant(project.id, { tenantKey, displayName: tenantKey, enabled: true });
    }
  }
  acmeKey = await newKey(acme.production, acme.ownerId);
  acmeSigner = signerOf(acmeKey);
});

afterAll(async () => {
  await purgeIsolationRows();
});

beforeEach(() => {
  mocks.dispatchDatasetRequest.mockReset();
  mocks.dispatchDatasetRequest.mockImplementation(async () => Response.json({ data: [] }));
  mocks.getSession.mockResolvedValue(null);
});

describe("managed signing keys (real Postgres)", () => {
  it("stores only the public key, under a credential the app owns and Keys never shows", async () => {
    const [row] = await db
      .select()
      .from(projectSigningKeys)
      .where(eq(projectSigningKeys.id, acmeKey.key.id));
    expect(row).toMatchObject({ kid: acmeKey.key.kid, publicKey: acmeKey.privateJwk.x });
    expect(JSON.stringify(row)).not.toContain(acmeKey.privateJwk.d);
    const [credential] = await db
      .select()
      .from(gatewayCredentials)
      .where(eq(gatewayCredentials.id, row!.credentialId));
    expect(credential).toMatchObject({
      managedBy: "signing-key",
      roles: ["analyst"],
      tenantAuthority: { kind: "trusted-server" },
    });
    expect((await listGatewayCredentials(acme.production.id)).map((key) => key.id)).not.toContain(
      credential!.id,
    );
    const [created] = await db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, acmeKey.key.id),
          eq(auditEvents.action, "signing_key.created"),
        ),
      );
    expect(created?.metadata).toMatchObject({ kid: acmeKey.key.kid, label: "Production" });
    expect(JSON.stringify(created?.metadata)).not.toContain(acmeKey.privateJwk.d);
  });

  it("names its own project and customer origin in the one-time key JSON, and stores neither", async () => {
    expect(acmeKey.privateJwk).toMatchObject({
      hq_project: acme.production.protocolName,
      hq_endpoint: `https://${acme.production.endpointSlug}.hypequery.app`,
    });
    // Another organisation's key names its own project, never acme's.
    const globexKey = await createSigningKey({
      projectId: globex.production.id,
      label: "Globex JSON",
      roles: [],
      scopes: [],
      actorUserId: globex.ownerId,
    });
    if (globexKey === "limit") throw new Error("Unexpected key limit.");
    expect(globexKey.privateJwk).toMatchObject({
      hq_project: globex.production.protocolName,
      hq_endpoint: `https://${globex.production.endpointSlug}.hypequery.app`,
    });
    const [row] = await db
      .select()
      .from(projectSigningKeys)
      .where(eq(projectSigningKeys.id, acmeKey.key.id));
    expect(JSON.stringify(row)).not.toContain("hq_");
    expect(await revokeSigningKey(globex.production.id, globexKey.key.id, globex.ownerId)).toBe(
      true,
    );
  });

  it("queries as the tenant the token names, and only that tenant", async () => {
    const response = await call(acme.production, await token(acmeKey, acmeSigner, acme.production));
    expect(response.status).toBe(200);
    const [row] = await db
      .select({ credentialId: projectSigningKeys.credentialId })
      .from(projectSigningKeys)
      .where(eq(projectSigningKeys.id, acmeKey.key.id));
    expect(dispatched()).toMatchObject({
      principal: { subject: `embed:${row!.credentialId}:user-17`, roles: ["analyst"] },
      tenantId: "northwind",
    });

    // A header can't move it to another of the project's tenants.
    const moved = await call(acme.production, await token(acmeKey, acmeSigner, acme.production), {
      "x-hypequery-tenant-id": "contoso",
    });
    expect(moved.status).toBe(403);
    expect(mocks.dispatchDatasetRequest).toHaveBeenCalledTimes(1);
  });

  it("refuses project A's key at project B, whatever audience the token names", async () => {
    // Signed for B's audience with A's key: B has no key with that kid.
    expect(
      (await call(globex.production, await token(acmeKey, acmeSigner, globex.production))).status,
    ).toBe(401);
    // Signed for A, presented at B and at A's sibling project.
    const forA = await token(acmeKey, acmeSigner, acme.production);
    expect((await call(globex.production, forA)).status).toBe(401);
    expect((await call(acme.staging, forA)).status).toBe(401);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("refuses a token that names A's kid but is signed by another key", async () => {
    const other = await newKey(globex.production, globex.ownerId, "Globex");
    const forged = await token(
      { ...other, key: { ...other.key, kid: acmeKey.key.kid } },
      signerOf(other),
      acme.production,
    );
    expect((await call(acme.production, forged)).status).toBe(401);
    // Globex's own key works at Globex only.
    expect(
      (await call(globex.production, await token(other, signerOf(other), globex.production)))
        .status,
    ).toBe(200);
    expect(dispatched().tenantId).toBe("northwind");
  });

  it("accepts several active keys, and refuses a revoked key's tokens on the next call", async () => {
    const rotated = await newKey(acme.production, acme.ownerId, "Rotated");
    const rotatedSigner = signerOf(rotated);
    const oldToken = await token(acmeKey, acmeSigner, acme.production);
    const newToken = await token(rotated, rotatedSigner, acme.production);
    expect((await call(acme.production, oldToken)).status).toBe(200);
    expect((await call(acme.production, newToken)).status).toBe(200);

    expect(await revokeSigningKey(acme.production.id, acmeKey.key.id, acme.ownerId)).toBe(true);
    expect((await call(acme.production, oldToken)).status).toBe(401);
    expect((await call(acme.production, newToken)).status).toBe(200);
    // Revoking twice, or from another project, does nothing.
    expect(await revokeSigningKey(acme.production.id, acmeKey.key.id, acme.ownerId)).toBe(false);
    expect(await revokeSigningKey(globex.production.id, rotated.key.id, globex.ownerId)).toBe(
      false,
    );

    const [row] = await db
      .select()
      .from(projectSigningKeys)
      .where(eq(projectSigningKeys.id, acmeKey.key.id));
    const [credential] = await db
      .select({ revokedAt: gatewayCredentials.revokedAt })
      .from(gatewayCredentials)
      .where(eq(gatewayCredentials.id, row!.credentialId));
    expect(row?.revokedAt).not.toBeNull();
    expect(credential?.revokedAt).not.toBeNull();
    const revocations = await db
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, acmeKey.key.id),
          eq(auditEvents.action, "signing_key.revoked"),
        ),
      );
    expect(revocations).toHaveLength(1);
    const listed = await listSigningKeys(acme.production.id);
    expect(listed.map((key) => [key.label, key.revokedAt === null])).toEqual([
      ["Rotated", true],
      ["Production", false],
    ]);
  });

  it("works beside the project's own issuer, which keeps its own tokens", async () => {
    const project = acme.production;
    const [set] = await db.query.embedPermissionSets.findMany({
      where: (table, { eq: equals }) => equals(table.projectId, project.id),
    });
    await saveEmbedJwtIssuer(
      project.id,
      {
        credentialId: null,
        roles: [],
        scopes: [],
        issuer: "https://acme.eu.auth0.com/",
        audience: "https://api.acme.example",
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
    const idpToken = await new SignJWT({ org_id: "contoso" })
      .setProtectedHeader({ alg: "RS256", kid: "idp-1" })
      .setIssuer("https://acme.eu.auth0.com/")
      .setAudience("https://api.acme.example")
      .setSubject("auth0|user-9")
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(idp.privateKey);
    expect((await call(project, idpToken)).status).toBe(200);
    expect(dispatched().tenantId).toBe("contoso");

    const managed = await newKey(project, acme.ownerId, "Beside the issuer");
    expect((await call(project, await token(managed, signerOf(managed), project))).status).toBe(
      200,
    );
    expect(dispatched().tenantId).toBe("northwind");
  });

  it("caps a project's active keys, also when the last slot is raced for", async () => {
    const project = globex.staging;
    for (let index = 0; index < MAX_ACTIVE_SIGNING_KEYS - 1; index += 1) {
      await newKey(project, globex.ownerId, `Key ${index}`);
    }
    const create = (label: string) =>
      createSigningKey({
        projectId: project.id,
        label,
        roles: [],
        scopes: [],
        actorUserId: globex.ownerId,
      });
    // Each of these sees nine active keys before it writes; one slot is left.
    const raced = await Promise.all(
      Array.from({ length: 5 }, (_, index) => create(`Raced ${index}`)),
    );
    expect(raced.filter((outcome) => outcome === "limit")).toHaveLength(4);
    const active = (await listSigningKeys(project.id)).filter((key) => key.revokedAt === null);
    expect(active).toHaveLength(MAX_ACTIVE_SIGNING_KEYS);
    expect(await create("One too many")).toBe("limit");

    // A create that lost leaves no usable credential and no audit event behind.
    const credentials = await db
      .select({ id: gatewayCredentials.id })
      .from(gatewayCredentials)
      .where(
        and(
          eq(gatewayCredentials.projectId, project.id),
          eq(gatewayCredentials.managedBy, "signing-key"),
          isNull(gatewayCredentials.revokedAt),
        ),
      );
    expect(credentials).toHaveLength(MAX_ACTIVE_SIGNING_KEYS);
    const events = await db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(
        and(eq(auditEvents.projectId, project.id), eq(auditEvents.action, "signing_key.created")),
      );
    expect(events).toHaveLength(MAX_ACTIVE_SIGNING_KEYS);
  });
});
