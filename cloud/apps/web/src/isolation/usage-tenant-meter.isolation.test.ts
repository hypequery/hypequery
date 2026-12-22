import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/db";
import {
  embedJwtIssuers,
  embedOidcClients,
  embedPermissionSets,
  embedTenants,
  gatewayCredentials,
  gatewayRequestLogs,
  tenantMcpGrants,
  usageMeterEvents,
} from "@/db/schema";
import { createGatewayInvocationRecord } from "@/lib/request-logs/gateway-recorder";
import { getOrganizationTenantUsage } from "@/lib/usage-metering/store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let acme: SeededOrganisation;
let other: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("usage-tenant");
  other = await seedOrganisation("usage-tenant-other");
});

afterAll(async () => {
  await purgeIsolationRows();
  vi.restoreAllMocks();
});

/** One execution through the real gateway recorder: request log and ledger. */
async function execute(
  projectId: string,
  call: {
    tenantId?: string;
    subject?: string;
    transport?: "rest" | "mcp";
    status?: number;
    cacheStatus?: "hit" | "not-applicable";
  } = {},
) {
  const status = call.status ?? 200;
  const record = createGatewayInvocationRecord(
    {
      requestId: randomUUID(),
      traceId: randomUUID().replaceAll("-", ""),
      projectId,
      transport: call.transport ?? "rest",
      operation: "dataset-query",
      datasetName: "orders",
      method: "POST",
      path: "/orders",
      cacheStatus: call.cacheStatus ?? "not-applicable",
      actorKind: "credential",
      actorId: "credential-id",
      tenantId: call.tenantId ?? null,
    },
    { endUserSubject: call.subject ?? null },
  );
  await record.finish(
    Response.json(status === 200 ? { data: [] } : { error: "failed" }, { status }),
    { outcomeCategory: status === 200 ? "success" : "executor-unavailable" },
  );
}

/** The whole chain a tenant MCP grant hangs off, as sign-in leaves it. */
async function seedGrant(
  organisation: SeededOrganisation,
  tenantKey: string,
  dates: { createdAt?: Date; revokedAt?: Date | null } = {},
) {
  const projectId = organisation.production.id;
  const credentialId = randomUUID();
  await db.insert(gatewayCredentials).values({
    id: credentialId,
    projectId,
    createdByUserId: organisation.ownerId,
    label: "issuer",
    managedBy: "jwt-issuer",
    hashedToken: randomUUID(),
    tokenPrefix: "hqgw_",
    expiresAt: new Date("2099-01-01T00:00:00Z"),
  });
  let [issuer] = await db
    .select({ id: embedJwtIssuers.id })
    .from(embedJwtIssuers)
    .where(eq(embedJwtIssuers.projectId, projectId));
  if (!issuer) {
    [issuer] = await db
      .insert(embedJwtIssuers)
      .values({
        projectId,
        credentialId,
        issuer: "https://login.example/",
        audience: "hypequery",
        jwksUri: "https://login.example/jwks",
        algorithms: ["RS256"],
        tenantClaim: "org_id",
      })
      .returning({ id: embedJwtIssuers.id });
  }
  const secret = {
    keyProvider: "test",
    keyReference: null,
    encryptedDataKey: null,
    keyVersion: null,
    iv: "iv",
    ciphertext: "x",
  };
  const [oidc] = await db
    .insert(embedOidcClients)
    .values({
      projectId,
      jwtIssuerId: issuer!.id,
      issuer: "https://login.example/",
      authorizationEndpoint: "https://login.example/authorize",
      tokenEndpoint: "https://login.example/token",
      jwksUri: "https://login.example/jwks",
      idTokenAlgorithms: ["RS256"],
      tokenEndpointAuthMethod: "client_secret_basic",
      clientId: randomUUID(),
      clientSecret: secret as never,
      scopes: ["openid"],
    })
    .onConflictDoNothing()
    .returning({ id: embedOidcClients.id });
  const oidcClientId =
    oidc?.id ??
    (
      await db
        .select({ id: embedOidcClients.id })
        .from(embedOidcClients)
        .where(eq(embedOidcClients.projectId, projectId))
    )[0]!.id;
  const [permission] = await db
    .insert(embedPermissionSets)
    .values({
      projectId,
      name: `viewer-${randomUUID().slice(0, 8)}`,
      label: "Viewer",
      datasets: {},
      limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
    })
    .returning({ id: embedPermissionSets.id });
  await db.insert(tenantMcpGrants).values({
    projectId,
    oidcClientId,
    issuer: "https://login.example/",
    subject: `auth0|${randomUUID()}`,
    tenantKey,
    permissionSetId: permission!.id,
    constraints: [],
    clientId: "hqmci_test",
    clientName: "Claude",
    authenticatedAt: dates.createdAt ?? new Date(),
    ...(dates.createdAt ? { createdAt: dates.createdAt } : {}),
    revokedAt: dates.revokedAt ?? null,
  });
}

describe("tenant usage meter (real Postgres)", () => {
  it("splits usage by tenant, keeps each organisation's own, and matches the request log", async () => {
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await db.insert(embedTenants).values({
      projectId: acme.production.id,
      tenantKey: "northwind",
      displayName: "Northwind Traders",
    });

    // Northwind: three end users, REST and MCP, one of them twice.
    await execute(acme.production.id, { tenantId: "northwind", subject: "ann" });
    await execute(acme.production.id, { tenantId: "northwind", subject: "ann" });
    await execute(acme.production.id, { tenantId: "northwind", subject: "bob", transport: "mcp" });
    // An API key scoped to the tenant, acting for no end user.
    await execute(acme.production.id, { tenantId: "northwind" });
    // Logged, never metered: a failure and a cache hit.
    await execute(acme.production.id, { tenantId: "northwind", subject: "ann", status: 503 });
    await execute(acme.production.id, { tenantId: "northwind", cacheStatus: "hit" });
    // The same key in another project of this organisation is another tenant.
    await execute(acme.other.id, { tenantId: "northwind", subject: "ann" });
    await execute(acme.production.id, { tenantId: "contoso", transport: "mcp" });
    // A member's own query has no tenant.
    await execute(acme.production.id);
    // Another organisation's customer with the same tenant key and subject.
    await execute(other.production.id, { tenantId: "northwind", subject: "ann" });
    await execute(other.production.id, { tenantId: "northwind", subject: "ann" });

    const mine = await getOrganizationTenantUsage(acme.organizationId);
    expect(mine.unscoped).toEqual({ rest: 1n, mcp: 0n, total: 1n });
    expect(
      mine.tenants.map(({ projectId, tenantKey, tenantName, rest, mcp, endUsers }) => ({
        projectId,
        tenantKey,
        tenantName,
        rest,
        mcp,
        endUsers,
      })),
    ).toEqual([
      {
        projectId: acme.production.id,
        tenantKey: "northwind",
        tenantName: "Northwind Traders",
        rest: 3n,
        mcp: 1n,
        endUsers: 2,
      },
      {
        projectId: acme.production.id,
        tenantKey: "contoso",
        tenantName: null,
        rest: 0n,
        mcp: 1n,
        endUsers: 0,
      },
      {
        projectId: acme.other.id,
        tenantKey: "northwind",
        tenantName: null,
        rest: 1n,
        mcp: 0n,
        endUsers: 1,
      },
    ]);
    expect(mine.connectedTenants.current).toBe(3);

    const theirs = await getOrganizationTenantUsage(other.organizationId);
    expect(theirs.tenants).toEqual([
      expect.objectContaining({
        projectId: other.production.id,
        tenantKey: "northwind",
        total: 2n,
        endUsers: 1,
      }),
    ]);
    expect(theirs.unscoped.total).toBe(0n);

    // The ledger and the request log agree per tenant on billable work.
    const projectIds = [acme.production.id, acme.other.id, other.production.id];
    const ledger = await db
      .select({
        projectId: usageMeterEvents.projectId,
        tenantKey: usageMeterEvents.tenantKey,
        total: sql<number>`count(*)::int`,
      })
      .from(usageMeterEvents)
      .where(inArray(usageMeterEvents.projectId, projectIds))
      .groupBy(usageMeterEvents.projectId, usageMeterEvents.tenantKey);
    const logged = await db
      .select({
        projectId: gatewayRequestLogs.projectId,
        tenantKey: gatewayRequestLogs.tenantId,
        total: sql<number>`count(*)::int`,
      })
      .from(gatewayRequestLogs)
      .where(
        and(
          inArray(gatewayRequestLogs.projectId, projectIds),
          eq(gatewayRequestLogs.outcomeCategory, "success"),
          ne(gatewayRequestLogs.cacheStatus, "hit"),
        ),
      )
      .groupBy(gatewayRequestLogs.projectId, gatewayRequestLogs.tenantId);
    const key = (row: { projectId: string; tenantKey: string | null }) =>
      `${row.projectId}:${row.tenantKey}`;
    const sorted = (rows: typeof ledger) => [...rows].sort((a, b) => key(a).localeCompare(key(b)));
    expect(sorted(ledger)).toEqual(sorted(logged));
    expect(ledger.reduce((sum, row) => sum + row.total, 0)).toBe(9);

    // Subjects are stored only as digests.
    const subjects = await db
      .select({ subjectHash: usageMeterEvents.subjectHash })
      .from(usageMeterEvents)
      .where(
        and(
          inArray(usageMeterEvents.projectId, projectIds),
          isNotNull(usageMeterEvents.subjectHash),
        ),
      );
    expect(subjects.length).toBe(6);
    for (const { subjectHash } of subjects) expect(subjectHash).toMatch(/^[0-9a-f]{64}$/);
    // The same subject in two organisations is not the same pseudonym.
    const pseudonyms = new Set(subjects.map((row) => row.subjectHash));
    expect(pseudonyms.size).toBe(4);
  });

  it("counts tenants with active MCP access as connected, within their own organisation", async () => {
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const longAgo = new Date(Date.UTC(now.getUTCFullYear() - 1, 0, 1));
    // Connected with no query this month.
    await seedGrant(acme, "initech");
    // Revoked before last month began: connected in neither month.
    await seedGrant(acme, "hooli", { createdAt: longAgo, revokedAt: longAgo });
    // Revoked during last month: connected last month only.
    await seedGrant(acme, "soylent", {
      createdAt: longAgo,
      revokedAt: new Date(monthStart.getTime() - 86_400_000),
    });
    // Another organisation's grant never counts here.
    await seedGrant(other, "umbrella");

    const mine = await getOrganizationTenantUsage(acme.organizationId);
    expect(mine.connectedTenants.current).toBe(4);
    expect(mine.tenants.map((tenant) => tenant.tenantKey)).toContain("initech");
    expect(mine.tenants.map((tenant) => tenant.tenantKey)).not.toContain("hooli");
    expect(mine.tenants.map((tenant) => tenant.tenantKey)).not.toContain("soylent");
    expect(mine.tenants.map((tenant) => tenant.tenantKey)).not.toContain("umbrella");
    expect(mine.tenants.find((tenant) => tenant.tenantKey === "initech")).toMatchObject({
      total: 0n,
      mcpGrant: true,
    });
    expect(mine.connectedTenants.previous).toBe(1);

    const theirs = await getOrganizationTenantUsage(other.organizationId);
    expect(theirs.connectedTenants.current).toBe(2);
    expect(theirs.tenants.map((tenant) => tenant.tenantKey).sort()).toEqual([
      "northwind",
      "umbrella",
    ]);
  });
});
