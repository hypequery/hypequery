import { eq, sql } from "drizzle-orm";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Tenant failures are debuggable by the customer and invisible
 * to everyone else, against a real Postgres.
 *
 * - The caller's response is identical whatever the cause: a tenant key that
 *   exists only in another organisation, one that exists nowhere, a disabled
 *   customer; an expired, mis-issued or forged token.
 * - The owning project's request history records the specific cause.
 * - No other organisation or project sees those rows, and the reason recorded
 *   for another organisation's tenant is the same as for an unknown one.
 */

const keyPair = await generateKeyPair("RS256");
const stranger = await generateKeyPair("RS256");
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
import { POST as MCP_POST } from "@/app/api/gateway/[project]/mcp/route";
import { db } from "@/db";
import { gatewayRequestLogs } from "@/db/schema";
import { serverEnvironment } from "@/lib/config/server-environment";
import { createEmbedPermissionSet, createEmbedTenant } from "@/lib/embed-access/store";
import { saveEmbedJwtIssuer } from "@/lib/embed-jwt/store";
import { signEmbedToken } from "@/lib/embed-tokens/token";
import { saveAllowedOrigins } from "@/lib/embed-settings/store";
import { createGatewayCredential } from "@/lib/gateway-credentials/store";
import { resetAccessRefusalWindows } from "@/lib/request-logs/access-refusal-recorder";
import { getRequestLogOverview } from "@/lib/request-logs/store";
import {
  purgeIsolationRows,
  seedOrganisation,
  type SeededOrganisation,
  type SeededProject,
} from "./fixtures";

const DATASET_PATH = ["api", "analytics", "datasets", "orders", "query"];
const ISSUER = "https://acme.eu.auth0.com/";
const AUDIENCE = "https://api.acme.example";
/** A customer only globex has. Acme's callers must not be able to tell it exists. */
const GLOBEX_TENANT = "globex-secret";

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let issuerCredentialId: string;
let boundKey: string;
let boundCredentialId: string;
let permissionSetId: string;

const limits = { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 };

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");

  // Acme trusts its identity provider for any tenant the registry allows,
  // and only accepts customers it registered.
  const issuerCredential = await createGatewayCredential({
    projectId: acme.production.id,
    createdByUserId: acme.ownerId,
    label: "idp tokens",
    roles: ["analyst"],
    scopes: ["mcp:invoke"],
    tenantAuthority: { kind: "trusted-server" },
  });
  issuerCredentialId = issuerCredential.id;
  const bound = await createGatewayCredential({
    projectId: acme.production.id,
    createdByUserId: acme.ownerId,
    label: "northwind backend",
    roles: ["analyst"],
    scopes: ["mcp:invoke"],
    tenantAuthority: { kind: "bound", tenants: ["northwind"] },
  });
  boundKey = bound.token;
  boundCredentialId = bound.id;
  await saveAllowedOrigins(acme.production.id, [], 0, "listed");
  await createEmbedTenant(acme.production.id, {
    tenantKey: "northwind",
    displayName: "Northwind",
    enabled: true,
  });
  await createEmbedTenant(acme.production.id, {
    tenantKey: "disabled-co",
    displayName: "Disabled Co",
    enabled: false,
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
  permissionSetId = set.id;
  await saveEmbedJwtIssuer(
    acme.production.id,
    {
      credentialId: issuerCredentialId,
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

  // The tenant key acme's callers will probe, registered in another organisation.
  await createEmbedTenant(globex.production.id, {
    tenantKey: GLOBEX_TENANT,
    displayName: "Globex secret",
    enabled: true,
  });
});

afterAll(async () => {
  await purgeIsolationRows();
});

beforeEach(async () => {
  mocks.dispatchDatasetRequest.mockReset();
  mocks.dispatchDatasetRequest.mockImplementation(async () => Response.json({ data: [] }));
  mocks.getSession.mockResolvedValue(null);
  resetAccessRefusalWindows();
  await db.delete(gatewayRequestLogs).where(eq(gatewayRequestLogs.projectId, acme.production.id));
});

function jwt(
  claims: Record<string, unknown> = {},
  {
    iss = ISSUER,
    aud = AUDIENCE,
    key = keyPair.privateKey,
    exp = "10m",
    iat,
  }: {
    iss?: string;
    aud?: string;
    key?: CryptoKey;
    exp?: string | number;
    iat?: number;
  } = {},
) {
  return new SignJWT({ org_id: "northwind", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(iss)
    .setAudience(aud)
    .setSubject("auth0|user-17")
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(key);
}

function rest(project: SeededProject, token: string, headers: Record<string, string> = {}) {
  return POST(
    new Request(
      `https://app.hypequery.test/api/gateway/${project.protocolName}/execute/${DATASET_PATH.join("/")}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
          ...headers,
        },
        body: JSON.stringify({ measures: ["revenue"] }),
      },
    ),
    { params: Promise.resolve({ project: project.protocolName, path: DATASET_PATH }) },
  );
}

function mcp(project: SeededProject, token: string, headers: Record<string, string> = {}) {
  return MCP_POST(
    new Request(`https://app.hypequery.test/api/gateway/${project.protocolName}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
    { params: Promise.resolve({ project: project.protocolName }) },
  );
}

/** Everything a caller can observe about a response. */
async function observed(response: Response) {
  return {
    status: response.status,
    headers: [...response.headers.entries()].sort(([a], [b]) => a.localeCompare(b)),
    body: await response.text(),
  };
}

async function refusals(projectId: string) {
  return db
    .select({
      failureCode: gatewayRequestLogs.failureCode,
      outcomeCategory: gatewayRequestLogs.outcomeCategory,
      operation: gatewayRequestLogs.operation,
      transport: gatewayRequestLogs.transport,
      tenantId: gatewayRequestLogs.tenantId,
      actorId: gatewayRequestLogs.actorId,
      endUserSubjectHash: gatewayRequestLogs.endUserSubjectHash,
    })
    .from(gatewayRequestLogs)
    .where(eq(gatewayRequestLogs.projectId, projectId))
    .orderBy(gatewayRequestLogs.startedAt);
}

describe("tenant failure modes (real Postgres)", () => {
  it("answers another org's tenant, an unknown one and a disabled one identically", async () => {
    const responses = [];
    for (const tenant of [GLOBEX_TENANT, "nowhere-co", "disabled-co"]) {
      responses.push(await observed(await rest(acme.production, await jwt({ org_id: tenant }))));
    }
    expect(responses[0]!.status).toBe(403);
    expect(responses[1]).toEqual(responses[0]);
    expect(responses[2]).toEqual(responses[0]);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();

    // The customer sees why. Another org's tenant reads exactly like an unknown one.
    const rows = await refusals(acme.production.id);
    expect(rows.map((row) => [row.tenantId, row.failureCode])).toEqual([
      [GLOBEX_TENANT, "HQ_CLOUD_ACCESS_TENANT_NOT_REGISTERED"],
      ["nowhere-co", "HQ_CLOUD_ACCESS_TENANT_NOT_REGISTERED"],
      ["disabled-co", "HQ_CLOUD_ACCESS_TENANT_DISABLED"],
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        operation: "access",
        transport: "rest",
        outcomeCategory: "forbidden",
        actorId: issuerCredentialId,
      });
      // The end user is a pseudonym, never their subject.
      expect(row.endUserSubjectHash).toMatch(/^[0-9a-f]{64}$/);
    }
    // Probing acme registered nothing anywhere and wrote nothing to globex.
    expect(await refusals(globex.production.id)).toEqual([]);
  });

  it("answers expired, mis-issued and forged tokens identically, naming only the signed ones", async () => {
    const now = Math.floor(Date.now() / 1_000);
    const tokens = [
      await jwt({}, { exp: now - 120, iat: now - 600 }),
      await jwt({}, { iss: "https://other.example/" }),
      await jwt({}, { aud: "https://other.example" }),
      await jwt({}, { key: stranger.privateKey }),
    ];
    const responses = [];
    for (const token of tokens) responses.push(await observed(await rest(acme.production, token)));
    expect(responses[0]!.status).toBe(401);
    for (const response of responses) expect(response).toEqual(responses[0]);

    const rows = await refusals(acme.production.id);
    expect(rows.map((row) => row.failureCode)).toEqual([
      "HQ_CLOUD_ACCESS_TOKEN_EXPIRED",
      "HQ_CLOUD_ACCESS_TOKEN_ISSUER_MISMATCH",
      "HQ_CLOUD_ACCESS_TOKEN_AUDIENCE_MISMATCH",
    ]);
    expect(rows.every((row) => row.outcomeCategory === "unauthenticated")).toBe(true);
  });

  it("records an expired minted token for the project it was minted for", async () => {
    const keys = serverEnvironment().embedSigningKeys!;
    const { token } = await signEmbedToken(
      {
        credentialId: issuerCredentialId,
        target: acme.production.target,
        subject: "user-17",
        tenantId: "northwind",
        permissionSetId,
        constraints: [],
      },
      keys,
      { now: new Date(Date.now() - 60 * 60 * 1_000), ttlSeconds: 600 },
    );
    const atAcme = await observed(await rest(acme.production, token));
    // The same token at another org's project proves nothing about it: no row there.
    const atGlobex = await observed(await rest(globex.production, token));
    expect(atAcme.status).toBe(401);
    expect(atGlobex).toEqual(atAcme);
    expect((await refusals(acme.production.id)).map((row) => row.failureCode)).toEqual([
      "HQ_CLOUD_ACCESS_TOKEN_EXPIRED",
    ]);
    expect(await refusals(globex.production.id)).toEqual([]);
  });

  it("answers a bound key naming another org's tenant like any other tenant, on REST and MCP", async () => {
    const rest1 = await observed(
      await rest(acme.production, boundKey, { "x-hypequery-tenant-id": GLOBEX_TENANT }),
    );
    const rest2 = await observed(
      await rest(acme.production, boundKey, { "x-hypequery-tenant-id": "nowhere-co" }),
    );
    expect(rest1.status).toBe(403);
    expect(rest2).toEqual(rest1);
    const mcp1 = await observed(
      await mcp(acme.production, boundKey, { "x-hypequery-tenant-id": GLOBEX_TENANT }),
    );
    const mcp2 = await observed(
      await mcp(acme.production, boundKey, { "x-hypequery-tenant-id": "nowhere-co" }),
    );
    expect(mcp1.status).toBe(403);
    expect(mcp2).toEqual(mcp1);

    const rows = await refusals(acme.production.id);
    expect(rows.map((row) => [row.transport, row.tenantId, row.failureCode])).toEqual([
      ["rest", GLOBEX_TENANT, "HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED"],
      ["rest", "nowhere-co", "HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED"],
      ["mcp", GLOBEX_TENANT, "HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED"],
      ["mcp", "nowhere-co", "HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED"],
    ]);
    expect(rows.every((row) => row.actorId === boundCredentialId)).toBe(true);
    expect(await refusals(globex.production.id)).toEqual([]);
  });

  it("shows the reasons on the owning project's Logs only", async () => {
    await rest(acme.production, await jwt({ org_id: "disabled-co" }));
    await rest(acme.production, boundKey, { "x-hypequery-tenant-id": GLOBEX_TENANT });

    const refused = await getRequestLogOverview(acme.production.id, { reason: "refused" });
    expect(refused.entries.map((entry) => entry.failureCode).sort()).toEqual([
      "HQ_CLOUD_ACCESS_TENANT_DISABLED",
      "HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED",
    ]);
    const disabled = await getRequestLogOverview(acme.production.id, {
      reason: "HQ_CLOUD_ACCESS_TENANT_DISABLED",
    });
    expect(disabled.entries).toHaveLength(1);
    expect(disabled.entries[0]).toMatchObject({ operation: "access", tenantId: "disabled-co" });

    // Another project in the same org, and the other org, see none of it.
    expect((await getRequestLogOverview(acme.other.id, { reason: "refused" })).entries).toEqual([]);
    for (const project of [globex.production, globex.staging, globex.other]) {
      expect((await getRequestLogOverview(project.id)).entries).toEqual([]);
    }
    // Nothing about globex's tenant was ever written outside acme's own refusal row.
    const [mentions] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(gatewayRequestLogs)
      .where(eq(gatewayRequestLogs.tenantId, GLOBEX_TENANT));
    expect(mentions?.count).toBe(1);
  });
});
