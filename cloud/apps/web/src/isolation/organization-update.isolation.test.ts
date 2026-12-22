import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { auditEvents, connectorGrant, mcpOAuthClient, organization } from "@/db/schema";
import { authenticateConnectorToken, connectorResource } from "@/lib/connector/oauth";
import { createConnectorExecutor } from "@/lib/connector/executor";
import { CONNECTOR_SCOPES } from "@/lib/connector/tools";
import { createManagementToken } from "@/lib/management-tokens/store";
import { oauthIssuer } from "@/lib/mcp-oauth/metadata";
import { handleOperationRequest } from "@/lib/operations/http";
import { addMember, purgeIsolationRows, seedOrganisation, seedUser } from "./fixtures";

/**
 * `organization.update` without a browser session. A management token
 * on `/v1` and a connector grant on `/mcp` run Better Auth's own organisation
 * update as their member, against a real, migrated Postgres: only the
 * caller's organisation changes, a Developer is refused as in the dashboard,
 * a slug change asks first and can't take another organisation's slug, and
 * every change is audited with the token or grant used.
 */

let acme: Awaited<ReturnType<typeof seedOrganisation>>;
let globex: Awaited<ReturnType<typeof seedOrganisation>>;
let admin: string;
let developer: string;
let adminToken: { id: string; token: string };
let developerToken: { id: string; token: string };
let globexToken: { id: string; token: string };
const clientId = `iso-org-update-${randomUUID()}`;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("ou-acme");
  globex = await seedOrganisation("ou-globex");
  admin = await seedUser("ou-admin");
  developer = await seedUser("ou-developer");
  await addMember(acme.organizationId, admin, "admin");
  await addMember(acme.organizationId, developer, "member");
  const issue = (userId: string, organizationId: string) =>
    createManagementToken({ userId, organizationId, label: "isolation", createdVia: "cli" });
  adminToken = await issue(admin, acme.organizationId);
  developerToken = await issue(developer, acme.organizationId);
  globexToken = await issue(globex.ownerId, globex.organizationId);
  await db.insert(mcpOAuthClient).values({
    id: clientId,
    clientId,
    redirectUris: ["http://127.0.0.1:49233/callback"],
  });
});

afterAll(async () => {
  await purgeIsolationRows();
  await db.delete(mcpOAuthClient).where(eq(mcpOAuthClient.clientId, clientId));
});

function update(token: string, body: unknown) {
  const url = new URL("http://localhost:3000/v1/org");
  return handleOperationRequest(
    new Request(url, {
      method: "PATCH",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    ["org"],
  );
}

async function code(response: Response) {
  if (response.ok) return response.status;
  return ((await response.json()) as { error: { code: string } }).error.code;
}

async function settings(organizationId: string) {
  const [row] = await db
    .select({ name: organization.name, slug: organization.slug })
    .from(organization)
    .where(eq(organization.id, organizationId));
  return row!;
}

async function audited(organizationId: string) {
  return db
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.organizationId, organizationId),
        eq(auditEvents.action, "organization.updated"),
      ),
    );
}

describe("organization.update with a management token (real Postgres)", () => {
  it("renames only the token's organisation, audited as its member", async () => {
    const before = await settings(globex.organizationId);
    expect(await code(await update(adminToken.token, { name: "Acme Isolation" }))).toBe(200);
    expect(await settings(acme.organizationId)).toMatchObject({ name: "Acme Isolation" });
    expect(await settings(globex.organizationId)).toEqual(before);
    const [event] = await audited(acme.organizationId);
    expect(event).toMatchObject({
      actorType: "user",
      actorUserId: admin,
      actorCredentialId: adminToken.id,
      targetType: "organization",
      targetId: acme.organizationId,
    });
    expect(event!.metadata).toMatchObject({ name: "Acme Isolation", via: "management-token" });
    expect(await audited(globex.organizationId)).toHaveLength(0);
  });

  it("refuses a Developer, as the dashboard does", async () => {
    expect(await code(await update(developerToken.token, { name: "Developer Co" }))).toBe(
      "FORBIDDEN",
    );
    expect(await settings(acme.organizationId)).toMatchObject({ name: "Acme Isolation" });
  });

  it("asks before changing the slug and never takes another organisation's", async () => {
    const original = await settings(acme.organizationId);
    const theirs = (await settings(globex.organizationId)).slug;
    expect(await code(await update(adminToken.token, { slug: `${original.slug}-x` }))).toBe(
      "CONFIRMATION_REQUIRED",
    );
    expect(await code(await update(adminToken.token, { slug: theirs, confirm: true }))).toBe(
      "ORGANIZATION_SLUG_TAKEN",
    );
    expect(await settings(acme.organizationId)).toEqual(original);
    expect((await settings(globex.organizationId)).slug).toBe(theirs);

    const renamed = await update(adminToken.token, { slug: `${original.slug}-x`, confirm: true });
    expect(await renamed.json()).toMatchObject({
      organization: { id: acme.organizationId, slug: `${original.slug}-x` },
    });
    expect((await settings(acme.organizationId)).slug).toBe(`${original.slug}-x`);
    expect((await settings(globex.organizationId)).slug).toBe(theirs);
  });

  it("lets another organisation's owner change only their own", async () => {
    const ours = await settings(acme.organizationId);
    expect(await code(await update(globexToken.token, { name: "Globex Isolation" }))).toBe(200);
    expect(await settings(globex.organizationId)).toMatchObject({ name: "Globex Isolation" });
    expect(await settings(acme.organizationId)).toEqual(ours);
  });
});

describe("organization.update through the connector", () => {
  it("offers organization_update and audits the grant", async () => {
    await db.insert(connectorGrant).values({
      userId: admin,
      clientId,
      organizationId: acme.organizationId,
      scopes: [...CONNECTOR_SCOPES],
      tenants: [],
    });
    const issuer = oauthIssuer()!;
    const caller = await authenticateConnectorToken("hqmcp_isolation", {
      introspect: async () => ({
        active: true,
        aud: connectorResource(issuer),
        sub: admin,
        client_id: clientId,
        scope: "manage:read manage:write",
      }),
    });
    expect(caller).not.toBeNull();
    const executor = createConnectorExecutor({
      request: new Request(`${issuer}/mcp`, { method: "POST" }),
      actor: caller!.actor,
      scopes: caller!.scopes,
      signal: new AbortController().signal,
    });
    const names = (await executor.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("organization_update");

    const called = await executor.callTool("organization_update", { name: "Acme via Connector" });
    expect(called.isError).toBeFalsy();
    expect(await settings(acme.organizationId)).toMatchObject({ name: "Acme via Connector" });
    const events = await audited(acme.organizationId);
    const viaConnector = events.find(
      (event) => event.actorCredentialId === caller!.actor.connectorGrant!.id,
    );
    expect(viaConnector?.metadata).toMatchObject({ name: "Acme via Connector", via: "connector" });
  });
});
