import { and, arrayContains, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { SYSTEM_ACTOR, type AuditActor } from "@/lib/audit/events";
import { atomically, auditEventForProject, revokedInThisWrite } from "@/lib/audit/store";
import { rolesWith } from "@/lib/organizations/capabilities";
import {
  mcpOAuthClient,
  mcpOAuthGrant,
  member,
  oauthAccessToken,
  oauthConsent,
  oauthRefreshToken,
  projects,
} from "@/db/schema";

export type McpOAuthGrant = {
  readonly id: string;
  /** The user who approved the grant, and whom its MCP calls count against. */
  readonly userId: string;
  readonly projectId: string;
  readonly roles: readonly string[];
  readonly scopes: readonly string[];
  readonly tenants: readonly string[];
};

/**
 * A grant remains usable only while its approver belongs to the target's
 * organisation in a role that may approve MCP clients: demoting an
 * Admin ends their clients' access on the next call.
 */
export async function getLiveMcpOAuthGrant(userId: string, clientId: string, resource: string) {
  const rows = await db
    .select({
      id: mcpOAuthGrant.id,
      userId: mcpOAuthGrant.userId,
      projectId: mcpOAuthGrant.projectId,
      roles: mcpOAuthGrant.roles,
      scopes: mcpOAuthGrant.scopes,
      tenants: mcpOAuthGrant.tenants,
    })
    .from(mcpOAuthGrant)
    .innerJoin(projects, eq(mcpOAuthGrant.projectId, projects.id))
    .innerJoin(
      member,
      and(
        eq(member.organizationId, projects.organizationId),
        eq(member.userId, userId),
        inArray(member.role, [...rolesWith("mcp:connect")]),
      ),
    )
    .where(
      and(
        eq(mcpOAuthGrant.userId, userId),
        eq(mcpOAuthGrant.clientId, clientId),
        eq(mcpOAuthGrant.resource, resource),
        isNull(mcpOAuthGrant.revokedAt),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export async function approveMcpOAuthGrant(input: {
  userId: string;
  clientId: string;
  resource: string;
  projectId: string;
  roles: readonly string[];
  scopes: readonly string[];
  tenants: readonly string[];
}) {
  const rows = await db
    .insert(mcpOAuthGrant)
    .values({
      userId: input.userId,
      clientId: input.clientId,
      resource: input.resource,
      projectId: input.projectId,
      roles: [...input.roles],
      scopes: [...new Set(["mcp:invoke", ...input.scopes])],
      tenants: [...input.tenants],
    })
    .onConflictDoUpdate({
      target: [mcpOAuthGrant.userId, mcpOAuthGrant.clientId, mcpOAuthGrant.resource],
      set: {
        projectId: input.projectId,
        roles: [...input.roles],
        scopes: [...new Set(["mcp:invoke", ...input.scopes])],
        tenants: [...input.tenants],
        revokedAt: null,
        updatedAt: new Date(),
      },
    })
    .returning({ id: mcpOAuthGrant.id });
  return rows[0]!.id;
}

export async function revokeMcpOAuthGrant(
  projectId: string,
  id: string,
  actor: AuditActor = SYSTEM_ACTOR,
) {
  const [grant] = await db
    .select({
      userId: mcpOAuthGrant.userId,
      clientId: mcpOAuthGrant.clientId,
      resource: mcpOAuthGrant.resource,
    })
    .from(mcpOAuthGrant)
    .where(and(eq(mcpOAuthGrant.projectId, projectId), eq(mcpOAuthGrant.id, id)))
    .limit(1);
  if (!grant) return false;

  // First make every MCP request fail closed, then remove provider state. A
  // retry completes cleanup if storage failed after the grant was revoked.
  // Only the revocation itself is audited, in the same transaction.
  const now = new Date();
  await atomically((executor) => [
    executor
      .update(mcpOAuthGrant)
      .set({ revokedAt: now })
      .where(and(eq(mcpOAuthGrant.id, id), isNull(mcpOAuthGrant.revokedAt))),
    executor.execute(
      auditEventForProject({
        projectId,
        actor,
        action: "api_key.revoked",
        targetType: "mcp_oauth_grant",
        targetId: id,
        metadata: {
          kind: "oauth",
          projectId,
          clientId: grant.clientId,
          grantUserId: grant.userId,
        },
        createdAt: now,
        onlyIf: revokedInThisWrite(mcpOAuthGrant, eq(mcpOAuthGrant.id, id), now),
      }),
    ),
  ]);
  const subject = (
    table: typeof oauthAccessToken | typeof oauthRefreshToken | typeof oauthConsent,
  ) =>
    and(
      eq(table.userId, grant.userId),
      eq(table.clientId, grant.clientId),
      arrayContains(table.resources, [grant.resource]),
    );
  await db.delete(oauthAccessToken).where(subject(oauthAccessToken));
  await db.delete(oauthRefreshToken).where(subject(oauthRefreshToken));
  await db.delete(oauthConsent).where(subject(oauthConsent));
  return true;
}

export async function listMcpOAuthGrants(projectId: string) {
  return db
    .select({
      id: mcpOAuthGrant.id,
      clientId: mcpOAuthGrant.clientId,
      clientName: mcpOAuthClient.name,
      roles: mcpOAuthGrant.roles,
      scopes: mcpOAuthGrant.scopes,
      tenants: mcpOAuthGrant.tenants,
      createdAt: mcpOAuthGrant.createdAt,
      revokedAt: mcpOAuthGrant.revokedAt,
    })
    .from(mcpOAuthGrant)
    .innerJoin(mcpOAuthClient, eq(mcpOAuthGrant.clientId, mcpOAuthClient.clientId))
    .where(eq(mcpOAuthGrant.projectId, projectId));
}
