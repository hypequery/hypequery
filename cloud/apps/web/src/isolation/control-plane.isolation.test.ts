import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/db";
import { gatewayCredentials, mcpSessions, member, projects } from "@/db/schema";
import { resolveDeploymentTargetAccess } from "@/lib/control-plane/access";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import {
  authenticateGatewayCredential,
  createGatewayCredential,
  listGatewayCredentials,
  revokeGatewayCredential,
} from "@/lib/gateway-credentials/store";
import { authorizeMcpRequest, type McpPrincipalContext } from "@/lib/mcp/authorization";
import {
  closeMcpSession,
  openMcpSession,
  readMcpSession,
  recordListedGeneration,
} from "@/lib/mcp/sessions";
import {
  addMember,
  purgeIsolationRows,
  seedOrganisation,
  seedUser,
  type SeededProject,
  type SeededOrganisation,
} from "./fixtures";

/**
 * Control-plane isolation between organisations and their projects,
 * against a real migrated Postgres.
 *
 * These exercise the production stores and their SQL, not mocks of them: the
 * properties under test live in the joins, so a mocked database could only
 * restate the assertion.
 */

let acme: SeededOrganisation;
let globex: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
});

afterAll(async () => {
  await purgeIsolationRows();
});

async function credentialFor(
  project: SeededProject,
  owner: string,
  scopes: readonly string[] = [],
) {
  return createGatewayCredential({
    projectId: project.id,
    createdByUserId: owner,
    label: "isolation",
    roles: ["analyst"],
    scopes,
  });
}

describe("gateway credentials are bound to exactly one project", () => {
  it("authenticate only at the project they were issued for", async () => {
    const credential = await credentialFor(acme.production, acme.ownerId);

    const own = await authenticateGatewayCredential(credential.token, acme.production.target);
    expect(own?.projectId).toBe(acme.production.id);

    for (const elsewhere of [
      acme.staging, // sibling project of the same organisation
      acme.other, // unrelated project of the same organisation
      globex.production, // other organisation
      globex.staging,
    ]) {
      expect(await authenticateGatewayCredential(credential.token, elsewhere.target)).toBeNull();
    }
  });

  it("stop authenticating once revoked", async () => {
    const credential = await credentialFor(acme.production, acme.ownerId);
    expect(await revokeGatewayCredential(acme.production.id, credential.id)).toBe(true);

    expect(
      await authenticateGatewayCredential(credential.token, acme.production.target),
    ).toBeNull();
  });

  it("stop authenticating once expired", async () => {
    const credential = await credentialFor(acme.production, acme.ownerId);
    const afterExpiry = new Date(credential.expiresAt.getTime() + 1);

    expect(
      await authenticateGatewayCredential(credential.token, acme.production.target, afterExpiry),
    ).toBeNull();
  });

  it("cannot be revoked or listed through another organisation's project", async () => {
    const credential = await credentialFor(acme.production, acme.ownerId);

    expect(await revokeGatewayCredential(globex.production.id, credential.id)).toBe(false);
    expect(
      await authenticateGatewayCredential(credential.token, acme.production.target),
    ).not.toBeNull();

    const listed = await listGatewayCredentials(globex.production.id);
    expect(listed.map((row) => row.id)).not.toContain(credential.id);
  });
});

describe("signed-in users reach only their own organisation's targets", () => {
  it("resolves access and role for a member, and nothing for a non-member", async () => {
    const principal = { kind: "session" as const, userId: acme.ownerId };

    const own = await resolveDeploymentTargetAccess(principal, acme.production.target);
    expect(own).toMatchObject({
      projectId: acme.production.id,
      organizationId: acme.organizationId,
      role: "owner",
    });

    expect(
      await resolveDeploymentTargetAccess(principal, globex.production.target),
    ).toBeUndefined();
    expect(await resolveDeploymentTargetAccess(principal, globex.other.target)).toBeUndefined();
  });

  it("loses access as soon as membership is removed, whatever session it still holds", async () => {
    const departing = await seedUser("acme-departing");
    await addMember(acme.organizationId, departing, "member");
    const principal = { kind: "session" as const, userId: departing };
    expect(await resolveDeploymentTargetAccess(principal, acme.production.target)).toBeDefined();

    await db
      .delete(member)
      .where(and(eq(member.organizationId, acme.organizationId), eq(member.userId, departing)));

    expect(await resolveDeploymentTargetAccess(principal, acme.production.target)).toBeUndefined();
  });

  it("resolves a member of both organisations to the organisation that owns the target", async () => {
    const consultant = await seedUser("consultant");
    await addMember(acme.organizationId, consultant, "member");
    await addMember(globex.organizationId, consultant, "admin");
    const principal = { kind: "session" as const, userId: consultant };

    expect(await resolveDeploymentTargetAccess(principal, acme.production.target)).toMatchObject({
      organizationId: acme.organizationId,
      role: "member",
    });
    expect(await resolveDeploymentTargetAccess(principal, globex.production.target)).toMatchObject({
      organizationId: globex.organizationId,
      role: "admin",
    });
  });

  it("does not let a deployment credential reach any project but its own", async () => {
    const principal = {
      kind: "credential" as const,
      userId: acme.ownerId,
      credentialId: "isolation",
      projectId: acme.production.id,
      scope: "deploy:submit",
    };

    expect(await resolveDeploymentTargetAccess(principal, acme.production.target)).toBeDefined();
    for (const elsewhere of [acme.staging, acme.other, globex.production]) {
      expect(await resolveDeploymentTargetAccess(principal, elsewhere.target)).toBeUndefined();
    }
  });
});

describe("hosted MCP", () => {
  function bearer(token: string, tenantId?: string) {
    return new Request("https://example.test/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        ...(tenantId === undefined ? {} : { "x-hypequery-tenant-id": tenantId }),
      },
    });
  }

  it("authorizes a credential only at its own endpoint, and only with mcp:invoke", async () => {
    const withScope = await credentialFor(acme.production, acme.ownerId, ["mcp:invoke"]);
    const withoutScope = await credentialFor(acme.production, acme.ownerId);

    const own = await authorizeMcpRequest(bearer(withScope.token), acme.production.target);
    expect(own).toMatchObject({ ok: true, context: { projectId: acme.production.id } });

    for (const elsewhere of [acme.staging, acme.other, globex.production]) {
      expect(await authorizeMcpRequest(bearer(withScope.token), elsewhere.target)).toEqual({
        ok: false,
        reason: "invalid-credential",
      });
    }
    expect(await authorizeMcpRequest(bearer(withoutScope.token), acme.production.target)).toEqual({
      ok: false,
      reason: "missing-scope",
    });
  });

  it("uses current credential tenant policy for MCP authority", async () => {
    const credential = await createGatewayCredential({
      projectId: acme.production.id,
      createdByUserId: acme.ownerId,
      label: "MCP bound tenant",
      roles: ["analyst"],
      scopes: ["mcp:invoke"],
      tenantAuthority: { kind: "bound", tenants: ["customer-42"] },
    });

    expect(
      await authorizeMcpRequest(bearer(credential.token), acme.production.target),
    ).toMatchObject({
      ok: true,
      context: { tenantId: "customer-42" },
    });
    expect(
      await authorizeMcpRequest(bearer(credential.token, "customer-43"), acme.production.target),
    ).toMatchObject({
      ok: false,
      reason: "tenant-forbidden",
      refusal: { code: "HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED" },
    });

    await db
      .update(gatewayCredentials)
      .set({ tenantAuthority: { kind: "bound", tenants: ["customer-43", "customer-44"] } })
      .where(eq(gatewayCredentials.id, credential.id));
    expect(
      await authorizeMcpRequest(bearer(credential.token), acme.production.target),
    ).toMatchObject({
      ok: false,
      reason: "tenant-forbidden",
      refusal: { code: "HQ_CLOUD_ACCESS_TENANT_REQUIRED" },
    });
    expect(
      await authorizeMcpRequest(bearer(credential.token, "customer-44"), acme.production.target),
    ).toMatchObject({ ok: true, context: { tenantId: "customer-44" } });

    await revokeGatewayCredential(acme.production.id, credential.id);
    expect(
      await authorizeMcpRequest(bearer(credential.token, "customer-44"), acme.production.target),
    ).toEqual({ ok: false, reason: "invalid-credential" });
  });

  it("hides another organisation's target from a signed-in user", async () => {
    const request = new Request("https://example.test/mcp", {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
    });
    const getSession = async () => ({ user: { id: acme.ownerId } });

    expect(await authorizeMcpRequest(request, globex.production.target, { getSession })).toEqual({
      ok: false,
      reason: "unknown-target",
    });
  });

  describe("sessions cannot be replayed by another actor or project", () => {
    const actor = (project: SeededProject, credentialId: string): McpPrincipalContext => ({
      principal: { subject: credentialId, roles: [], scopes: ["mcp:invoke"] },
      projectId: project.id,
      actor: { kind: "credential", credentialId },
    });

    it("reads a session only for the actor and project that opened it", async () => {
      const owner = actor(acme.production, "credential-owner");
      const session = await openMcpSession(owner);

      expect(await readMcpSession(session.id, owner)).toMatchObject({ ok: true });

      for (const intruder of [
        actor(acme.production, "credential-other"), // same project, other credential
        actor(acme.staging, "credential-owner"), // same credential id, sibling project
        actor(globex.production, "credential-owner"), // other organisation
        {
          ...owner,
          actor: { kind: "session" as const, userId: "credential-owner" },
        }, // same id, other actor kind
      ]) {
        expect(await readMcpSession(session.id, intruder)).toEqual({
          ok: false,
          reason: "unknown",
        });
      }
    });

    it("cannot be closed by another actor, and is unusable once closed or expired", async () => {
      const owner = actor(acme.production, "credential-closer");
      const session = await openMcpSession(owner);

      expect(await closeMcpSession(session.id, actor(globex.production, "credential-closer"))).toBe(
        false,
      );
      expect(await readMcpSession(session.id, owner)).toMatchObject({ ok: true });

      const expiring = await openMcpSession(owner, new Date(Date.now() - 13 * 60 * 60 * 1_000));
      expect(await readMcpSession(expiring.id, owner)).toMatchObject({ ok: false });

      expect(await closeMcpSession(session.id, owner)).toBe(true);
      expect(await readMcpSession(session.id, owner)).toMatchObject({ ok: false });
    });

    it("never extends an expired session, and deletes dead ones as the project opens more", async () => {
      const owner = actor(acme.staging, "credential-pruner");
      const expired = await openMcpSession(owner, new Date(Date.now() - 13 * 60 * 60 * 1_000));
      await recordListedGeneration(expired.id, "revision-1");
      expect(await readMcpSession(expired.id, owner)).toEqual({ ok: false, reason: "unknown" });

      const closed = await openMcpSession(owner);
      await closeMcpSession(closed.id, owner);
      const elsewhere = await openMcpSession(
        actor(globex.staging, "credential-pruner"),
        new Date(Date.now() - 13 * 60 * 60 * 1_000),
      );
      const live = await openMcpSession(owner);

      const remaining = await db
        .select({ id: mcpSessions.id })
        .from(mcpSessions)
        .where(eq(mcpSessions.actorId, "credential-pruner"));
      // Only this project's dead sessions go; another project's wait for its own.
      expect(remaining.map((row) => row.id).sort()).toEqual([elsewhere.id, live.id].sort());
    });
  });
});

describe("targets resolve to their own active contract", () => {
  it("serves each project its own release, never a neighbour's", async () => {
    for (const project of [
      acme.production,
      acme.staging,
      acme.other,
      globex.production,
      globex.staging,
      globex.other,
    ]) {
      const active = await readActiveDeploymentContract(project.target);
      expect(active?.activationRevision).toBe(project.revision);
      expect(active?.deployment.datasets[0]?.source).toBe(project.table);
    }
  });

  it("refuses to give two organisations the same protocol project name", async () => {
    await expect(
      db.insert(projects).values({
        organizationId: globex.organizationId,
        slug: "impostor",
        protocolName: acme.production.target.project,
        name: "impostor",
      }),
    ).rejects.toThrow();
  });
});

describe("credentials never outlive their project's ownership", () => {
  it("does not authenticate a credential whose row was moved to another project", async () => {
    // Defence in depth for a bad migration or manual edit: the token matches
    // by hash, but the join is on the row's project, so the credential
    // follows the row and does not keep its old target.
    const credential = await credentialFor(acme.production, acme.ownerId);
    await db
      .update(gatewayCredentials)
      .set({ projectId: globex.production.id })
      .where(eq(gatewayCredentials.id, credential.id));

    expect(
      await authenticateGatewayCredential(credential.token, acme.production.target),
    ).toBeNull();
  });
});
