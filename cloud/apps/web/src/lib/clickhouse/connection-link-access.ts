import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { member, organization } from "@/db/schema";
import { can } from "@/lib/organizations/capabilities";
import { listDeploymentTargets } from "@/lib/projects/provisioning";
import { readConnectionLink, type ConnectionLink } from "./connection-links";

/**
 * Who may use a connection link: the member it was made for, signed in,
 * still allowed to manage connections in the link's organisation (whatever
 * organisation is active in the dashboard), for a project that still exists.
 */
export type ConnectionLinkAccess =
  | {
      readonly status: "ok";
      readonly link: ConnectionLink;
      readonly organizationName: string;
      readonly target: Awaited<ReturnType<typeof listDeploymentTargets>>[number];
    }
  | { readonly status: "invalid" }
  | { readonly status: "forbidden" };

export async function authorizeConnectionLink(
  token: string,
  userId: string,
): Promise<ConnectionLinkAccess> {
  const link = await readConnectionLink(token, userId);
  if (!link) return { status: "invalid" };
  const membership = (
    await db
      .select({ role: member.role, name: organization.name })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(and(eq(member.organizationId, link.organizationId), eq(member.userId, userId)))
      .limit(1)
  )[0];
  if (!membership || !can(membership.role, "connection:manage")) return { status: "forbidden" };
  const targets = (await listDeploymentTargets(link.organizationId)).filter(
    (target) => target.project.id === link.projectId,
  );
  // A project with several targets predates projects-only; it can't be told apart here.
  if (targets.length !== 1) return { status: "invalid" };
  return { status: "ok", link, organizationName: membership.name, target: targets[0]! };
}
