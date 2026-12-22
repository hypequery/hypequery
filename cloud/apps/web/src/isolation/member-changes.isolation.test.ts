import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/db";
import {
  auditEvents,
  cliAuthorizationCodes,
  cliDeviceAuthorization,
  connectorGrant,
  deploymentCredentials,
  invitation,
  managementToken,
  mcpOAuthClient,
  mcpOAuthGrant,
  member,
} from "@/db/schema";
import { auth } from "@/auth";
import { authenticateConnectorToken, connectorResource } from "@/lib/connector/oauth";
import { createConnectorExecutor } from "@/lib/connector/executor";
import { CONNECTOR_SCOPES } from "@/lib/connector/tools";
import {
  authenticateDeploymentCredential,
  createDeploymentCredential,
} from "@/lib/deployment-credentials/store";
import { createManagementToken } from "@/lib/management-tokens/store";
import { approveMcpOAuthGrant, getLiveMcpOAuthGrant } from "@/lib/mcp-oauth/provider-grants";
import { oauthIssuer } from "@/lib/mcp-oauth/metadata";
import { handleOperationRequest } from "@/lib/operations/http";
import { saveOrganizationAccessPolicy } from "@/lib/organizations/access-policy-service";
import { addMember, purgeIsolationRows, seedOrganisation, seedUser } from "./fixtures";

/**
 * Member changes without a browser session. A management token on
 * `/v1` and a connector grant on `/mcp` run Better Auth's own organization
 * endpoints as their member, against a real, migrated Postgres: the invite
 * domain policy refuses as it does in the dashboard, every change is audited
 * with the token or grant used, and a removed member's credentials stop.
 */

const sent = vi.hoisted(() => ({ to: [] as string[] }));
vi.mock("resend", () => ({
  Resend: class {
    emails = {
      send: async ({ to }: { to: string }) => {
        sent.to.push(to);
        return { data: { id: "isolation" }, error: null };
      },
    };
  },
}));

let org: Awaited<ReturnType<typeof seedOrganisation>>;
let other: Awaited<ReturnType<typeof seedOrganisation>>;
let admin: string;
let developer: string;
let cliSignIn: { id: string; token: string };
let deployKey: { id: string; token: string };
const mcpResource = `https://iso-member-changes-${randomUUID()}.hypequery.test/mcp`;
let adminToken: { id: string; token: string };
let developerToken: { id: string; token: string };
const clientId = `iso-member-changes-${randomUUID()}`;

beforeAll(async () => {
  await purgeIsolationRows();
  org = await seedOrganisation("mc-a");
  other = await seedOrganisation("mc-b");
  admin = await seedUser("mc-admin");
  developer = await seedUser("mc-developer");
  await addMember(org.organizationId, admin, "admin");
  await addMember(org.organizationId, developer, "member");
  await saveOrganizationAccessPolicy(org.organizationId, {
    inviteMode: "approved-domains",
    approvedDomains: ["acme.test"],
  });
  const issue = (userId: string) =>
    createManagementToken({
      userId,
      organizationId: org.organizationId,
      label: "isolation",
      createdVia: "cli",
    });
  adminToken = await issue(admin);
  developerToken = await issue(developer);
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

function v1(token: string, method: string, path: string, body?: unknown) {
  const url = new URL(`http://localhost:3000/v1/${path}`);
  return handleOperationRequest(
    new Request(url, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    url.pathname.slice("/v1/".length).split("/"),
  );
}

async function code(response: Response) {
  if (response.ok) return response.status;
  return ((await response.json()) as { error: { code: string } }).error.code;
}

async function memberId(organizationId: string, userId: string) {
  const [row] = await db
    .select({ id: member.id, role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)));
  return row;
}

async function events(action: string, targetId: string) {
  return db
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.organizationId, org.organizationId),
        eq(auditEvents.action, action as never),
        eq(auditEvents.targetId, targetId),
      ),
    );
}

async function pendingInvitations(email: string) {
  return db
    .select({ id: invitation.id, role: invitation.role })
    .from(invitation)
    .where(
      and(
        eq(invitation.organizationId, org.organizationId),
        eq(invitation.email, email),
        eq(invitation.status, "pending"),
      ),
    );
}

describe("member changes with a management token", () => {
  it("applies the invite domain policy and audits the invitation as the token's member", async () => {
    expect(
      await code(
        await v1(adminToken.token, "POST", "org/members/invitations", {
          email: "sam@elsewhere.test",
          role: "member",
        }),
      ),
    ).toBe("FORBIDDEN");
    expect(await pendingInvitations("sam@elsewhere.test")).toHaveLength(0);
    expect(sent.to).not.toContain("sam@elsewhere.test");

    const response = await v1(adminToken.token, "POST", "org/members/invitations", {
      email: "sam@acme.test",
      role: "member",
    });
    expect(response.status).toBe(200);
    const [pending] = await pendingInvitations("sam@acme.test");
    expect(pending).toMatchObject({ role: "member" });
    expect(sent.to).toContain("sam@acme.test");

    const [event] = await events("member.invited", pending!.id);
    expect(event).toMatchObject({
      actorType: "user",
      actorUserId: admin,
      actorCredentialId: adminToken.id,
    });
    expect(event!.metadata).toMatchObject({
      email: "sam@acme.test",
      role: "member",
      via: "management-token",
    });
  });

  it("cancels the invitation, audited, only with confirmation", async () => {
    const [pending] = await pendingInvitations("sam@acme.test");
    const path = `org/members/invitations/${pending!.id}`;
    expect(await code(await v1(adminToken.token, "DELETE", path))).toBe("CONFIRMATION_REQUIRED");
    expect(await code(await v1(adminToken.token, "DELETE", `${path}?confirm=true`))).toBe(200);

    expect(await pendingInvitations("sam@acme.test")).toHaveLength(0);
    const [event] = await events("member.invitation_canceled", pending!.id);
    expect(event).toMatchObject({ actorUserId: admin, actorCredentialId: adminToken.id });
    expect(event!.metadata).toMatchObject({ via: "management-token" });
  });

  it("cancels only a pending invitation: an accepted one reads as absent and isn't audited", async () => {
    const response = await v1(adminToken.token, "POST", "org/members/invitations", {
      email: "joined@acme.test",
      role: "member",
    });
    expect(response.status).toBe(200);
    const [pending] = await pendingInvitations("joined@acme.test");
    await db.update(invitation).set({ status: "accepted" }).where(eq(invitation.id, pending!.id));

    expect(
      await code(
        await v1(adminToken.token, "DELETE", `org/members/invitations/${pending!.id}?confirm=true`),
      ),
    ).toBe("MEMBER_NOT_FOUND");
    const [after] = await db
      .select({ status: invitation.status })
      .from(invitation)
      .where(eq(invitation.id, pending!.id));
    expect(after!.status).toBe("accepted");
    expect(await events("member.invitation_canceled", pending!.id)).toHaveLength(0);
  });

  it("keeps a Developer's token, and an Admin's token, within the role rules", async () => {
    const target = await memberId(org.organizationId, developer);
    const owner = await memberId(org.organizationId, org.ownerId);
    const self = await memberId(org.organizationId, admin);

    // A Developer can't manage members at all.
    expect(
      await code(
        await v1(developerToken.token, "POST", "org/members/invitations", {
          email: "kim@acme.test",
          role: "member",
        }),
      ),
    ).toBe("FORBIDDEN");
    // An Admin can't make an Owner, touch one, or change themselves.
    const patch = (id: string, role: string) =>
      v1(adminToken.token, "PATCH", `org/members/${id}`, { role, confirm: true });
    expect(await code(await patch(target!.id, "owner"))).toBe("FORBIDDEN");
    expect(await code(await patch(owner!.id, "member"))).toBe("FORBIDDEN");
    expect(await code(await patch(self!.id, "member"))).toBe("FORBIDDEN");
    expect(
      await code(await v1(adminToken.token, "DELETE", `org/members/${owner!.id}?confirm=true`)),
    ).toBe("FORBIDDEN");
    // Another organisation's member reads as absent.
    const foreign = await memberId(other.organizationId, other.ownerId);
    expect(await code(await patch(foreign!.id, "member"))).toBe("MEMBER_NOT_FOUND");

    expect((await memberId(org.organizationId, org.ownerId))!.role).toBe("owner");
    expect((await memberId(org.organizationId, admin))!.role).toBe("admin");
    expect((await memberId(other.organizationId, other.ownerId))!.role).toBe("owner");
  });

  it("changes a role, audited as the token's member", async () => {
    const target = await memberId(org.organizationId, developer);
    const response = await v1(adminToken.token, "PATCH", `org/members/${target!.id}`, {
      role: "admin",
      confirm: true,
    });
    expect(response.status).toBe(200);
    expect((await memberId(org.organizationId, developer))!.role).toBe("admin");

    const [event] = await events("member.role_changed", target!.id);
    expect(event).toMatchObject({ actorUserId: admin, actorCredentialId: adminToken.id });
    expect(event!.metadata).toMatchObject({
      previousRole: "member",
      role: "admin",
      via: "management-token",
    });

    // Back to Developer for the removal below.
    await v1(adminToken.token, "PATCH", `org/members/${target!.id}`, {
      role: "member",
      confirm: true,
    });
  });
});

describe("member changes through the connector", () => {
  async function connector() {
    await db
      .insert(connectorGrant)
      .values({
        userId: admin,
        clientId,
        organizationId: org.organizationId,
        scopes: [...CONNECTOR_SCOPES],
        tenants: [],
      })
      .onConflictDoNothing();
    const issuer = oauthIssuer()!;
    // Introspection is Better Auth's job; the grant and membership are read live.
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
    return {
      caller: caller!,
      executor: createConnectorExecutor({
        request: new Request(`${issuer}/mcp`, { method: "POST" }),
        actor: caller!.actor,
        scopes: caller!.scopes,
        signal: new AbortController().signal,
      }),
    };
  }

  // Security assessment 2026-12: injected text could have the agent invite
  // the attacker, promote them, or widen who may be invited.
  it("keeps inviting, role changes and the invite policy off the connector", async () => {
    const { executor } = await connector();
    const names = (await executor.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("members_remove");
    for (const name of ["members_invite", "members_change_role", "org_set_access_policy"])
      expect(names).not.toContain(name);

    const refused = await executor.callTool("members_invite", {
      email: "lee@acme.test",
      role: "admin",
    });
    expect(refused.isError).toBe(true);
    expect(await pendingInvitations("lee@acme.test")).toHaveLength(0);
  });

  it("removes a member only with confirmation; their token and grant stop at once", async () => {
    await db
      .insert(connectorGrant)
      .values({
        userId: developer,
        clientId,
        organizationId: org.organizationId,
        scopes: [...CONNECTOR_SCOPES],
        tenants: [],
      })
      .onConflictDoNothing();
    expect(await code(await v1(developerToken.token, "GET", "org/management-tokens"))).toBe(200);
    // Everything else the Developer holds here as themselves.
    cliSignIn = await createDeploymentCredential({
      projectId: org.production.id,
      createdByUserId: developer,
      label: "isolation CLI",
      kind: "cli",
    });
    deployKey = await createDeploymentCredential({
      projectId: org.production.id,
      createdByUserId: developer,
      label: "isolation deploy key",
    });
    await approveMcpOAuthGrant({
      userId: developer,
      clientId,
      resource: mcpResource,
      projectId: org.production.id,
      roles: [],
      scopes: [],
      tenants: [],
    });
    const soon = new Date(Date.now() + 600_000);
    await db.insert(cliDeviceAuthorization).values({
      hashedDeviceCode: `iso-device-${randomUUID()}`,
      hashedUserCode: `iso-user-${randomUUID()}`,
      status: "approved",
      userId: developer,
      organizationId: org.organizationId,
      expiresAt: soon,
      approvedAt: new Date(),
    });
    await db.insert(cliAuthorizationCodes).values({
      projectId: org.production.id,
      userId: developer,
      hashedCode: `iso-code-${randomUUID()}`,
      codeChallenge: "challenge",
      redirectUri: "http://127.0.0.1:49233/callback",
      expiresAt: soon,
    });

    const { executor } = await connector();
    const target = await memberId(org.organizationId, developer);
    const unconfirmed = await executor.callTool("members_remove", { member: target!.id });
    expect(unconfirmed.structuredContent).toMatchObject({
      error: { code: "CONFIRMATION_REQUIRED" },
    });
    expect(await memberId(org.organizationId, developer)).toBeDefined();

    const removed = await executor.callTool("members_remove", {
      member: target!.id,
      confirm: true,
    });
    expect(removed.isError).toBeFalsy();
    expect(await memberId(org.organizationId, developer)).toBeUndefined();

    const [event] = await events("member.removed", target!.id);
    expect(event).toMatchObject({ actorUserId: admin });
    expect(event!.metadata).toMatchObject({ userId: developer, via: "connector" });

    expect(await code(await v1(developerToken.token, "GET", "org/management-tokens"))).toBe(
      "UNAUTHENTICATED",
    );
    const developerConnector = await authenticateConnectorToken("hqmcp_isolation", {
      introspect: async () => ({
        active: true,
        aud: connectorResource(oauthIssuer()!),
        sub: developer,
        client_id: clientId,
        scope: "manage:read",
      }),
    });
    expect(developerConnector).toBeNull();
  });
});

describe("a membership that ended", () => {
  const developerConnector = () =>
    authenticateConnectorToken("hqmcp_isolation", {
      introspect: async () => ({
        active: true,
        aud: connectorResource(oauthIssuer()!),
        sub: developer,
        client_id: clientId,
        scope: "manage:read",
      }),
    });

  it("revoked the removed member's own tokens, sign-ins and grants, audited as the remover's", async () => {
    const [token] = await db
      .select({ revokedAt: managementToken.revokedAt })
      .from(managementToken)
      .where(eq(managementToken.id, developerToken.id));
    expect(token!.revokedAt).toBeInstanceOf(Date);
    const [event] = await events("api_key.revoked", developerToken.id);
    expect(event).toMatchObject({ actorType: "user", actorUserId: admin });
    expect(event!.metadata).toMatchObject({ kind: "management", reason: "membership-ended" });

    const [grant] = await db
      .select({ revokedAt: connectorGrant.revokedAt })
      .from(connectorGrant)
      .where(and(eq(connectorGrant.userId, developer), eq(connectorGrant.clientId, clientId)));
    expect(grant!.revokedAt).toBeInstanceOf(Date);
    const [mcp] = await db
      .select({ revokedAt: mcpOAuthGrant.revokedAt })
      .from(mcpOAuthGrant)
      .where(and(eq(mcpOAuthGrant.userId, developer), eq(mcpOAuthGrant.resource, mcpResource)));
    expect(mcp!.revokedAt).toBeInstanceOf(Date);

    expect(await authenticateDeploymentCredential(cliSignIn.token)).toBeNull();
    const [device] = await db
      .select({ status: cliDeviceAuthorization.status })
      .from(cliDeviceAuthorization)
      .where(eq(cliDeviceAuthorization.userId, developer));
    expect(device!.status).toBe("denied");
    const [signInCode] = await db
      .select({ consumedAt: cliAuthorizationCodes.consumedAt })
      .from(cliAuthorizationCodes)
      .where(eq(cliAuthorizationCodes.userId, developer));
    expect(signInCode!.consumedAt).toBeInstanceOf(Date);
  });

  it("leaves the keys they created for the organisation working", async () => {
    expect(await authenticateDeploymentCredential(deployKey.token)).toMatchObject({
      credentialId: deployKey.id,
    });
    const [key] = await db
      .select({ revokedAt: deploymentCredentials.revokedAt })
      .from(deploymentCredentials)
      .where(eq(deploymentCredentials.id, deployKey.id));
    expect(key!.revokedAt).toBeNull();
  });

  it("gives a member who is added again none of it back", async () => {
    await addMember(org.organizationId, developer, "admin");
    expect((await memberId(org.organizationId, developer))!.role).toBe("admin");

    expect(await code(await v1(developerToken.token, "GET", "org/management-tokens"))).toBe(
      "UNAUTHENTICATED",
    );
    expect(await developerConnector()).toBeNull();
    expect(await getLiveMcpOAuthGrant(developer, clientId, mcpResource)).toBeNull();
    expect(await authenticateDeploymentCredential(cliSignIn.token)).toBeNull();

    // A new sign-in works as usual.
    const fresh = await createManagementToken({
      userId: developer,
      organizationId: org.organizationId,
      label: "isolation, again",
      createdVia: "cli",
    });
    expect(await code(await v1(fresh.token, "GET", "org/management-tokens"))).toBe(200);
  });

  it("revokes them when the member leaves, too", async () => {
    const leaverToken = await createManagementToken({
      userId: developer,
      organizationId: org.organizationId,
      label: "isolation, leaving",
      createdVia: "cli",
    });
    await db
      .insert(connectorGrant)
      .values({
        userId: developer,
        clientId,
        organizationId: org.organizationId,
        scopes: [...CONNECTOR_SCOPES],
        tenants: [],
      })
      .onConflictDoUpdate({
        target: [connectorGrant.userId, connectorGrant.clientId],
        set: { revokedAt: null },
      });
    expect(await developerConnector()).not.toBeNull();

    const context = await auth.$context;
    const session = await context.internalAdapter.createSession(developer);
    await auth.api.leaveOrganization({
      headers: new Headers({ authorization: `Bearer ${session.token}` }),
      body: { organizationId: org.organizationId },
    });
    expect(await memberId(org.organizationId, developer)).toBeUndefined();

    await addMember(org.organizationId, developer, "admin");
    expect(await code(await v1(leaverToken.token, "GET", "org/management-tokens"))).toBe(
      "UNAUTHENTICATED",
    );
    expect(await developerConnector()).toBeNull();
    const [event] = await events("api_key.revoked", leaverToken.id);
    expect(event).toMatchObject({ actorType: "user", actorUserId: developer });
  });
});
