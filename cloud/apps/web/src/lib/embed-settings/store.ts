import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { embedSettings, projects } from "@/db/schema";

/**
 * Tenants register on first verified use until an Admin lists them.
 * The column's default, and what `registerTenantOnFirstUse` assumes for a
 * project with no settings row.
 */
export const DEFAULT_TENANT_REGISTRATION = "automatic" as const;

const settingsColumns = {
  allowedOrigins: embedSettings.allowedOrigins,
  tenantRegistration: embedSettings.tenantRegistration,
  revision: embedSettings.revision,
  updatedAt: embedSettings.updatedAt,
};

/** The project's settings; a project never configured has none listed, at revision 0. */
export async function readEmbedSettings(projectId: string) {
  const [row] = await db
    .select(settingsColumns)
    .from(embedSettings)
    .where(eq(embedSettings.projectId, projectId))
    .limit(1);
  return (
    row ?? {
      allowedOrigins: [] as readonly string[],
      tenantRegistration: DEFAULT_TENANT_REGISTRATION,
      revision: 0,
      updatedAt: null,
    }
  );
}

/**
 * Replaces the allowed origins if the settings are still at
 * `expectedRevision` (0 for never saved). Returns `"stale"` when someone
 * saved first.
 */
export async function saveAllowedOrigins(
  projectId: string,
  origins: readonly string[],
  expectedRevision: number,
  /** Left as it is when omitted. */
  tenantRegistration?: "automatic" | "listed",
) {
  const registration = tenantRegistration === undefined ? {} : { tenantRegistration };
  const [row] =
    expectedRevision === 0
      ? await db
          .insert(embedSettings)
          .values({ projectId, allowedOrigins: origins, ...registration })
          .onConflictDoNothing({ target: embedSettings.projectId })
          .returning(settingsColumns)
      : await db
          .update(embedSettings)
          .set({
            allowedOrigins: origins,
            ...registration,
            revision: sql`${embedSettings.revision} + 1`,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(embedSettings.projectId, projectId),
              eq(embedSettings.revision, expectedRevision),
            ),
          )
          .returning(settingsColumns);
  return row ?? ("stale" as const);
}

/** The allowed origins of the project behind a customer endpoint slug. */
export async function readAllowedOriginsForEndpointSlug(
  endpointSlug: string,
): Promise<readonly string[] | null> {
  const [row] = await db
    .select({ allowedOrigins: embedSettings.allowedOrigins })
    .from(projects)
    .leftJoin(embedSettings, eq(embedSettings.projectId, projects.id))
    .where(eq(projects.endpointSlug, endpointSlug))
    .limit(1);
  if (!row) return null;
  return row.allowedOrigins ?? [];
}
