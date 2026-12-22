import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  cliAuthorizationCodes,
  cliDeviceAuthorization,
  connectorGrant,
  deploymentCredentials,
  managementToken,
  mcpOAuthGrant,
  projects,
} from "@/db/schema";
import { SYSTEM_ACTOR, type AuditActor } from "@/lib/audit/events";
import { atomically, auditEventValues } from "@/lib/audit/store";
import { revokeDeploymentCredential } from "@/lib/deployment-credentials/store";
import { managementTokenAuditInsert } from "@/lib/management-tokens/audit";
import { revokeMcpOAuthGrant } from "@/lib/mcp-oauth/provider-grants";

/**
 * What a member holds in one organisation that acts as them: every kind below
 * is refused while they aren't a member only because its check joins the
 * membership (or, for a CLI sign-in's `hqdp_` credential, isn't refused at
 * all). Ending the membership therefore has to revoke them, or joining again
 * would bring each one back with no new sign-in or consent.
 */
export type RevokedMemberCredentials = {
  /** `hqmt_v1_` management tokens. */
  readonly managementTokens: number;
  /** Approvals of an OAuth client on the connector. */
  readonly connectorGrants: number;
  /** Approvals of an OAuth client on a project's MCP endpoint. */
  readonly mcpGrants: number;
  /** The CLI sign-in's own deployment credentials (`kind = 'cli'`), never deploy keys. */
  readonly cliSignIns: number;
  /** Device sign-ins they approved that no CLI has collected yet. */
  readonly deviceSignIns: number;
  /** Loopback CLI sign-in codes not yet exchanged. */
  readonly cliCodes: number;
};

/**
 * Revokes everything `userId` holds in `organizationId`, for a membership that
 * has ended (removal or leaving). Keys they created for the organisation
 * (deploy keys, API keys) are the organisation's and stay. Safe to repeat:
 * each write only touches what is still live. Throws when a write fails; the
 * caller must not swallow it.
 */
export async function revokeMemberCredentials(input: {
  readonly organizationId: string;
  readonly userId: string;
  /** Who ended the membership, for the audit events. */
  readonly actor?: AuditActor;
  readonly now?: Date;
}): Promise<RevokedMemberCredentials> {
  const now = input.now ?? new Date();
  const actor = input.actor ?? SYSTEM_ACTOR;
  const audit = auditEventValues({
    organizationId: input.organizationId,
    actor,
    action: "api_key.revoked",
    targetType: "management_token",
    metadata: { kind: "management", reason: "membership-ended" },
    createdAt: now,
  });
  const ownProjects = db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.organizationId, input.organizationId));

  const tokens = await atomically((executor) => [
    executor
      .update(managementToken)
      .set({ revokedAt: now })
      .where(
        and(
          eq(managementToken.organizationId, input.organizationId),
          eq(managementToken.userId, input.userId),
          isNull(managementToken.revokedAt),
        ),
      )
      .returning({ id: managementToken.id }),
    // One event per token the update above revoked, not an earlier revocation.
    executor.execute(
      managementTokenAuditInsert({
        audit,
        where: sql`t.organization_id = ${input.organizationId}
          AND t.user_id = ${input.userId}
          AND t.revoked_at = ${now.toISOString()}::timestamptz`,
        perRow: true,
      }),
    ),
  ]);

  const grants = await db
    .update(connectorGrant)
    .set({ revokedAt: now, updatedAt: now })
    .where(
      and(
        eq(connectorGrant.organizationId, input.organizationId),
        eq(connectorGrant.userId, input.userId),
        isNull(connectorGrant.revokedAt),
      ),
    )
    .returning({ id: connectorGrant.id });

  // Approved but not yet collected: the next poll would mint a token.
  const devices = await db
    .update(cliDeviceAuthorization)
    .set({ status: "denied" })
    .where(
      and(
        eq(cliDeviceAuthorization.organizationId, input.organizationId),
        eq(cliDeviceAuthorization.userId, input.userId),
        eq(cliDeviceAuthorization.status, "approved"),
      ),
    )
    .returning({ id: cliDeviceAuthorization.id });

  const codes = await db
    .update(cliAuthorizationCodes)
    .set({ consumedAt: now })
    .where(
      and(
        eq(cliAuthorizationCodes.userId, input.userId),
        inArray(cliAuthorizationCodes.projectId, ownProjects),
        isNull(cliAuthorizationCodes.consumedAt),
      ),
    )
    .returning({ id: cliAuthorizationCodes.id });

  // These two have their own audited revocation, which also clears the OAuth
  // provider's tokens and consent for an MCP grant.
  const mcpGrants = await db
    .select({ id: mcpOAuthGrant.id, projectId: mcpOAuthGrant.projectId })
    .from(mcpOAuthGrant)
    .where(
      and(
        eq(mcpOAuthGrant.userId, input.userId),
        inArray(mcpOAuthGrant.projectId, ownProjects),
        isNull(mcpOAuthGrant.revokedAt),
      ),
    );
  for (const grant of mcpGrants) await revokeMcpOAuthGrant(grant.projectId, grant.id, actor);

  const cliSignIns = await db
    .select({ id: deploymentCredentials.id, projectId: deploymentCredentials.projectId })
    .from(deploymentCredentials)
    .where(
      and(
        eq(deploymentCredentials.createdByUserId, input.userId),
        eq(deploymentCredentials.kind, "cli"),
        inArray(deploymentCredentials.projectId, ownProjects),
        isNull(deploymentCredentials.revokedAt),
      ),
    );
  for (const credential of cliSignIns) {
    await revokeDeploymentCredential(credential.projectId, credential.id, { now, actor });
  }

  return {
    managementTokens: tokens.length,
    connectorGrants: grants.length,
    mcpGrants: mcpGrants.length,
    cliSignIns: cliSignIns.length,
    deviceSignIns: devices.length,
    cliCodes: codes.length,
  };
}
