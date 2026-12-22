import type {
  DeploymentControlPlaneAuthorizer,
  DeploymentAuthenticator,
  DeploymentAuthorizer,
} from "@hypequery/deployment";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { and, eq } from "drizzle-orm";
import { auth } from "@/auth";
import { db } from "@/db";
import { member, projects } from "@/db/schema";
import { protocolNameOfTarget } from "@/lib/projects/protocol-target";
import { authenticateDeploymentCredential } from "@/lib/deployment-credentials/store";
import { canDeploymentCredentialAccess } from "@/lib/deployment-credentials/token";
import { authenticateManagementToken } from "@/lib/management-tokens/store";
import { looksLikeManagementToken } from "@/lib/management-tokens/token";
import { can } from "@/lib/organizations/capabilities";
import { canAccessDeploymentTarget } from "./policy";
import { activationActor } from "./principal";
import { recordProtocolActivationActor } from "./version-activation";

export interface CloudSessionDeploymentPrincipal {
  readonly kind: "session";
  readonly userId: string;
}

export interface CloudCredentialDeploymentPrincipal {
  readonly kind: "credential";
  readonly userId: string;
  readonly credentialId: string;
  readonly projectId: string;
  readonly scope: string;
  /**
   * A CLI sign-in's credential rather than a deploy key. It is its member's
   * own (decision 0019 §3), so it stops when they leave the organisation or
   * can no longer publish. A deploy key belongs to the project.
   */
  readonly cli?: boolean;
}

/**
 * A management token: its user's live role in the token's
 * organisation, narrowed by its cap and, when set, limited to one project.
 */
export interface CloudManagementTokenDeploymentPrincipal {
  readonly kind: "management-token";
  readonly userId: string;
  readonly tokenId: string;
  readonly organizationId: string;
  readonly projectId: string | null;
  readonly capabilities: readonly string[] | null;
}

export type CloudDeploymentPrincipal =
  | CloudSessionDeploymentPrincipal
  | CloudCredentialDeploymentPrincipal
  | CloudManagementTokenDeploymentPrincipal;

export interface CloudDeploymentTargetAccess {
  readonly projectId: string;
  readonly organizationId: string;
  readonly role?: string;
}

export async function resolveDeploymentTargetAccess(
  principal: CloudDeploymentPrincipal,
  target: ProtocolDeploymentReleaseTarget,
): Promise<CloudDeploymentTargetAccess | undefined> {
  // A protocol target names a project by its protocol name; the app has no
  // environments, so any other environment token addresses nothing.
  const protocolName = protocolNameOfTarget(target);
  if (protocolName === null) return undefined;
  if (principal.kind === "credential") {
    const rows = await db
      .select({ projectId: projects.id, organizationId: projects.organizationId })
      .from(projects)
      .where(and(eq(projects.id, principal.projectId), eq(projects.protocolName, protocolName)))
      .limit(1);
    const project = rows[0];
    if (project && principal.cli) {
      const [membership] = await db
        .select({ role: member.role })
        .from(member)
        .where(
          and(
            eq(member.organizationId, project.organizationId),
            eq(member.userId, principal.userId),
          ),
        )
        .limit(1);
      if (!membership || !can(membership.role, "deployment:publish")) return undefined;
    }
    return project;
  }

  const rows = await db
    .select({
      projectId: projects.id,
      organizationId: projects.organizationId,
      role: member.role,
    })
    .from(projects)
    .innerJoin(
      member,
      and(eq(member.organizationId, projects.organizationId), eq(member.userId, principal.userId)),
    )
    .where(
      and(
        eq(projects.protocolName, protocolName),
        ...(principal.kind === "management-token"
          ? [
              eq(projects.organizationId, principal.organizationId),
              ...(principal.projectId ? [eq(projects.id, principal.projectId)] : []),
            ]
          : []),
      ),
    )
    .limit(1);
  return rows[0];
}

/** A session's or management token's access: the live role, then the token's cap. */
export function memberMayAccess(
  principal: CloudSessionDeploymentPrincipal | CloudManagementTokenDeploymentPrincipal,
  role: string,
  action: Parameters<typeof canAccessDeploymentTarget>[1],
): boolean {
  if (!canAccessDeploymentTarget(role, action)) return false;
  if (principal.kind !== "management-token" || principal.capabilities == null) return true;
  return action === "read-current-activation" || action === "read-activation-history"
    ? principal.capabilities.includes("workspace:view")
    : principal.capabilities.includes("deployment:publish");
}

export const cloudDeploymentAuthenticator: DeploymentAuthenticator<CloudDeploymentPrincipal> = {
  async authenticate({ token }) {
    if (looksLikeManagementToken(token)) {
      const authenticated = await authenticateManagementToken(token);
      return authenticated
        ? Object.freeze({
            kind: "management-token" as const,
            userId: authenticated.userId,
            tokenId: authenticated.tokenId,
            organizationId: authenticated.organizationId,
            projectId: authenticated.projectId,
            capabilities: authenticated.capabilities,
          })
        : null;
    }
    if (token.startsWith("hqdp_")) {
      const credential = await authenticateDeploymentCredential(token);
      return credential
        ? Object.freeze({
            kind: "credential" as const,
            userId: credential.createdByUserId,
            credentialId: credential.credentialId,
            projectId: credential.projectId,
            scope: credential.scope,
            ...(credential.kind === "cli" ? { cli: true } : {}),
          })
        : null;
    }

    const session = await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${token}` }),
    });
    return session ? Object.freeze({ kind: "session" as const, userId: session.user.id }) : null;
  },
};

export const cloudDeploymentSubmissionAuthorizer: DeploymentAuthorizer<CloudDeploymentPrincipal> = {
  async authorize({ principal, target }) {
    const access = await resolveDeploymentTargetAccess(principal, target);
    if (!access) return false;
    return principal.kind === "credential"
      ? canDeploymentCredentialAccess(principal.scope, "submit")
      : memberMayAccess(principal, access.role ?? "", "submit");
  },
};

export const cloudDeploymentControlAuthorizer: DeploymentControlPlaneAuthorizer<CloudDeploymentPrincipal> =
  {
    async authorize({ principal, action, target }) {
      const access = await resolveDeploymentTargetAccess(principal, target);
      if (!access) return false;
      const allowed =
        principal.kind === "credential"
          ? canDeploymentCredentialAccess(principal.scope, action)
          : memberMayAccess(principal, access.role ?? "", action);
      // Versions and activations record who published or rolled back.
      if (allowed && action === "activate") {
        recordProtocolActivationActor(activationActor(principal));
      }
      return allowed;
    },
  };
