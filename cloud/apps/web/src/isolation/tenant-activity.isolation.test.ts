import { randomUUID } from "node:crypto";
import type { MCPToolExecutor } from "@hypequery/mcp";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/db";
import {
  embedJwtIssuers,
  embedOidcClients,
  embedPermissionSets,
  gatewayCredentials,
  gatewayRequestLogs,
  tenantMcpGrants,
  usageMeterEvents,
} from "@/db/schema";
import { NOT_A_MEMBER } from "@/lib/dataset-access/member";
import { createRemoteMcpExecutor } from "@/lib/mcp/execution";
import { createGatewayInvocationRecord } from "@/lib/request-logs/gateway-recorder";
import type { RequestLogOperation } from "@/lib/request-logs/model";
import { getRequestLogOverview } from "@/lib/request-logs/store";
import { getTenantActivity } from "@/lib/request-logs/tenant-activity";
import { usageSubjectHash } from "@/lib/usage-metering/subject";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let acme: SeededOrganisation;
let other: SeededOrganisation;
const since = new Date(Date.now() - 60 * 60 * 1_000);

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("tenant-activity");
  other = await seedOrganisation("tenant-activity-other");
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterAll(async () => {
  await purgeIsolationRows();
  vi.restoreAllMocks();
});

/** A tenant MCP grant as sign-in leaves it, with the label Admins see. */
async function seedGrant(
  organisation: SeededOrganisation,
  tenantKey: string,
  subject: string,
  subjectLabel: string,
): Promise<{ grantId: string; credentialId: string }> {
  const projectId = organisation.production.id;
  const credentialId = randomUUID();
  await db.insert(gatewayCredentials).values({
    id: credentialId,
    projectId,
    createdByUserId: organisation.ownerId,
    label: "Sign-in issuer",
    managedBy: "jwt-issuer",
    hashedToken: randomUUID(),
    tokenPrefix: "hqgw_",
    expiresAt: new Date("2099-01-01T00:00:00Z"),
  });
  const [issuer] = await db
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
      clientSecret: {
        keyProvider: "test",
        keyReference: null,
        encryptedDataKey: null,
        keyVersion: null,
        iv: "iv",
        ciphertext: "x",
      } as never,
      scopes: ["openid"],
    })
    .returning({ id: embedOidcClients.id });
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
  const [grant] = await db
    .insert(tenantMcpGrants)
    .values({
      projectId,
      oidcClientId: oidc!.id,
      issuer: "https://login.example/",
      subject,
      subjectLabel,
      tenantKey,
      permissionSetId: permission!.id,
      constraints: [],
      clientId: "hqmci_test",
      clientName: "Claude",
      authenticatedAt: new Date(),
    })
    .returning({ id: tenantMcpGrants.id });
  return { grantId: grant!.id, credentialId };
}

/**
 * The hosted MCP executor as the route wires it for a tenant sign-in: the
 * real gateway recorder behind `createInvocation`, a catalog-only discovery
 * executor in front, and an executor that must never be reached by discovery.
 */
function tenantMcpExecutor(
  projectId: string,
  user: { tenantKey: string; subject: string; grantId: string; credentialId: string },
) {
  const discovery: MCPToolExecutor = {
    listTools: async () => ({ tools: [] }),
    callTool: async (name) =>
      name === "get_dataset_schema" || name === "list_datasets"
        ? { content: [{ type: "text", text: "{}" }], structuredContent: {} }
        : { isError: true, content: [{ type: "text", text: "Unknown tool" }] },
    listPrompts: async () => ({ prompts: [] }),
    getPrompt: async () => ({ messages: [] }),
    getManifestHash: () => "manifest",
  };
  const executorFetch = vi.fn(async () => {
    throw new Error("Discovery must never reach the executor.");
  });
  const executor = createRemoteMcpExecutor(
    discovery,
    {
      activationRevision: "a".repeat(64),
      principal: { subject: `embed:${user.credentialId}:${user.subject}`, roles: [], scopes: [] },
      tenantId: user.tenantKey,
      limiterIdentity: "unused",
      datasetAccess: NOT_A_MEMBER,
      projectId,
      limiter: { acquire: async () => ({ allowed: true as const, release: () => undefined }) },
      createInvocation: ({ requestId, traceId, datasetName, operation }) =>
        createGatewayInvocationRecord(
          {
            requestId,
            traceId,
            projectId,
            transport: "mcp",
            operation,
            datasetName,
            method: "MCP",
            path: `/${operation}`,
            cacheStatus: "not-applicable",
            actorKind: "credential",
            actorId: user.credentialId,
            tenantId: user.tenantKey,
            tenantMcpGrantId: user.grantId,
          },
          { endUserSubject: user.subject },
        ),
    },
    { fetch: executorFetch as never },
  );
  return { executor, executorFetch };
}

/** A REST query through the real recorder: logged and, on success, metered. */
async function restQuery(
  projectId: string,
  call: { tenantId: string; subject?: string; dataset: string; status?: number },
) {
  const status = call.status ?? 200;
  const record = createGatewayInvocationRecord(
    {
      requestId: randomUUID(),
      traceId: randomUUID().replaceAll("-", ""),
      projectId,
      transport: "rest",
      operation: "dataset-query",
      datasetName: call.dataset,
      method: "POST",
      path: `/${call.dataset}`,
      cacheStatus: "not-applicable",
      actorKind: "credential",
      actorId: "minting-credential",
      tenantId: call.tenantId,
    },
    { endUserSubject: call.subject ?? null },
  );
  await record.finish(
    Response.json(status === 200 ? { data: [] } : { error: "failed" }, { status }),
    { outcomeCategory: status === 200 ? "success" : "input-invalid" },
  );
}

async function loggedOperations(projectId: string): Promise<RequestLogOperation[]> {
  const rows = await db
    .select({ operation: gatewayRequestLogs.operation })
    .from(gatewayRequestLogs)
    .where(eq(gatewayRequestLogs.projectId, projectId));
  return rows.map((row) => row.operation).sort();
}

describe("per-tenant observability (real Postgres)", () => {
  it("logs a tenant user's discovery under their identity and never bills it", async () => {
    const ann = await seedGrant(acme, "northwind", "auth0|ann", "ann@northwind.example");
    const { executor, executorFetch } = tenantMcpExecutor(acme.production.id, {
      tenantKey: "northwind",
      subject: "auth0|ann",
      ...ann,
    });

    await executor.callTool("list_datasets", {});
    await executor.callTool("get_dataset_schema", { dataset: "orders" });
    await executor.callTool("get_dataset_schema", { dataset: "invoices" });

    expect(executorFetch).not.toHaveBeenCalled();
    expect(await loggedOperations(acme.production.id)).toEqual([
      "dataset-list",
      "dataset-schema",
      "dataset-schema",
    ]);
    const metered = await db
      .select({ requestId: usageMeterEvents.requestId })
      .from(usageMeterEvents)
      .where(inArray(usageMeterEvents.projectId, [acme.production.id]));
    expect(metered).toEqual([]);

    // The raw subject is nowhere in history; the pseudonym and grant are.
    const rows = await db
      .select()
      .from(gatewayRequestLogs)
      .where(eq(gatewayRequestLogs.projectId, acme.production.id));
    expect(JSON.stringify(rows)).not.toContain("auth0|ann");
    const pseudonym = usageSubjectHash(acme.production.id, "northwind", "auth0|ann");
    expect(new Set(rows.map((row) => row.endUserSubjectHash))).toEqual(new Set([pseudonym]));
    expect(new Set(rows.map((row) => row.tenantMcpGrantId))).toEqual(new Set([ann.grantId]));

    // Admins see the grant's label on the Logs page; other viewers the pseudonym.
    const forAdmin = await getRequestLogOverview(acme.production.id, {
      since,
      tenantId: "northwind",
      includeEndUserLabels: true,
    });
    expect(forAdmin.entries.map((entry) => entry.endUser)).toEqual(
      Array(3).fill({ subjectHash: pseudonym, label: "ann@northwind.example" }),
    );
    expect(forAdmin.entries.map((entry) => entry.actorLabel)).toEqual(
      Array(3).fill("Sign-in issuer"),
    );
    const forDeveloper = await getRequestLogOverview(acme.production.id, {
      since,
      tenantId: "northwind",
    });
    expect(forDeveloper.entries.map((entry) => entry.endUser?.label)).toEqual([null, null, null]);
    const byUser = await getRequestLogOverview(acme.production.id, {
      since,
      endUserSubjectHash: pseudonym,
    });
    expect(byUser.entries).toHaveLength(3);
  });

  it("summarises one tenant's activity and never shows another organisation's", async () => {
    // Acme's northwind: REST queries for bob (one failing) and an unscoped key.
    await restQuery(acme.production.id, {
      tenantId: "northwind",
      subject: "bob",
      dataset: "orders",
    });
    await restQuery(acme.production.id, {
      tenantId: "northwind",
      subject: "bob",
      dataset: "orders",
      status: 400,
    });
    await restQuery(acme.production.id, { tenantId: "northwind", dataset: "invoices" });
    await restQuery(acme.production.id, { tenantId: "contoso", subject: "bob", dataset: "orders" });
    // Control for the first test's empty ledger: successful queries are metered.
    const metered = await db
      .select({ operation: usageMeterEvents.transport })
      .from(usageMeterEvents)
      .where(eq(usageMeterEvents.projectId, acme.production.id));
    expect(metered).toHaveLength(3);
    // Another organisation's customer with the same key, subject and a grant.
    const otherAnn = await seedGrant(other, "northwind", "auth0|ann", "ann@other.example");
    const { executor } = tenantMcpExecutor(other.production.id, {
      tenantKey: "northwind",
      subject: "auth0|ann",
      ...otherAnn,
    });
    await executor.callTool("list_datasets", {});
    await restQuery(other.production.id, {
      tenantId: "northwind",
      subject: "carol",
      dataset: "secret_payroll",
    });
    // The other organisation's grant id copied onto an acme row lends it no label.
    await db.insert(gatewayRequestLogs).values({
      requestId: randomUUID(),
      projectId: acme.production.id,
      transport: "mcp",
      operation: "dataset-list",
      method: "MCP",
      path: "/list_datasets",
      status: 200,
      durationMs: 1,
      actorKind: "credential",
      actorId: "forged",
      tenantId: "northwind",
      endUserSubjectHash: "f".repeat(64),
      tenantMcpGrantId: otherAnn.grantId,
      outcomeCategory: "success",
      startedAt: new Date(),
    });

    const activity = await getTenantActivity(acme.production.id, "northwind", {
      since,
      includeEndUserLabels: true,
    });
    // 3 discovery calls from the first test, 3 REST calls here, 1 forged row.
    expect(activity).toMatchObject({
      tenantId: "northwind",
      calls: 7,
      queries: 3,
      discoveryCalls: 4,
      errors: 1,
      users: 3,
    });
    expect(activity.datasets.map((dataset) => dataset.datasetName).sort()).toEqual([
      "invoices",
      "orders",
    ]);
    expect(activity.failures).toEqual([
      { outcomeCategory: "input-invalid", failureCode: null, count: 1 },
    ]);
    const labels = activity.endUsers.map((endUser) => endUser.label);
    expect(labels).toContain("ann@northwind.example");
    expect(labels).not.toContain("ann@other.example");
    expect(
      activity.endUsers.find(
        (endUser) =>
          endUser.subjectHash === usageSubjectHash(acme.production.id, "northwind", "bob"),
      ),
    ).toMatchObject({ calls: 2, errors: 1, label: null });
    const serialized = JSON.stringify(activity);
    expect(serialized).not.toContain("secret_payroll");
    expect(serialized).not.toContain(usageSubjectHash(other.production.id, "northwind", "carol"));

    const theirs = await getTenantActivity(other.production.id, "northwind", {
      since,
      includeEndUserLabels: true,
    });
    expect(theirs).toMatchObject({ calls: 2, queries: 1, discoveryCalls: 1, users: 2 });
    expect(theirs.endUsers.map((endUser) => endUser.label)).not.toContain("ann@northwind.example");
    // A tenant key in another project of the same organisation is another tenant.
    expect((await getTenantActivity(acme.other.id, "northwind", { since })).calls).toBe(0);
  });
});
