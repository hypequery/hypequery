import { eq } from "drizzle-orm";
import { db } from "@/db";
import { projects } from "@/db/schema";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { projectProtocolTarget, protocolNameOfTarget } from "@/lib/projects/protocol-target";

/**
 * The project a customer hostname serves. Hostname lookup is authoritative;
 * caller-supplied path segments select nothing.
 */
export async function targetForEndpointSlug(
  endpointSlug: string,
): Promise<ProtocolDeploymentReleaseTarget | null> {
  const rows = await db
    .select({ protocolName: projects.protocolName })
    .from(projects)
    .where(eq(projects.endpointSlug, endpointSlug))
    .limit(1);
  const row = rows[0];
  return row ? projectProtocolTarget(row.protocolName) : null;
}

export async function endpointSlugForTarget(target: ProtocolDeploymentReleaseTarget) {
  const protocolName = protocolNameOfTarget(target);
  if (protocolName === null) return null;
  const rows = await db
    .select({ endpointSlug: projects.endpointSlug })
    .from(projects)
    .where(eq(projects.protocolName, protocolName))
    .limit(1);
  // Use the persisted slug; never derive a hostname from a protocol name.
  return rows[0]?.endpointSlug ?? null;
}

/** The customer origin's slug for a project, by its id. */
export async function endpointSlugForProject(projectId: string) {
  const rows = await db
    .select({ endpointSlug: projects.endpointSlug })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  return rows[0]?.endpointSlug ?? null;
}
