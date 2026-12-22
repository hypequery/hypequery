import { and, eq, ne } from "drizzle-orm";

import { db } from "@/db";
import { organization } from "@/db/auth-schema";
import { projects } from "@/db/schema";

/**
 * Whether the workspace slug is free: no other organisation has it as its
 * slug, and no other organisation's project serves at it. `organizationId`
 * excludes the member's own organisation, so keeping the current slug is fine.
 */
export async function isWorkspaceSlugAvailable(slug: string, organizationId?: string | null) {
  const [orgRows, projectRows] = await Promise.all([
    db
      .select({ id: organization.id })
      .from(organization)
      .where(
        organizationId
          ? and(eq(organization.slug, slug), ne(organization.id, organizationId))
          : eq(organization.slug, slug),
      )
      .limit(1),
    db
      .select({ id: projects.id })
      .from(projects)
      .where(
        organizationId
          ? and(eq(projects.endpointSlug, slug), ne(projects.organizationId, organizationId))
          : eq(projects.endpointSlug, slug),
      )
      .limit(1),
  ]);
  return orgRows.length === 0 && projectRows.length === 0;
}

/**
 * Removes an organisation the setup step just created, when its project
 * couldn't be. Members and invitations cascade; nothing else exists for it yet.
 */
export async function removeNewOrganization(organizationId: string) {
  await db.delete(organization).where(eq(organization.id, organizationId));
}
