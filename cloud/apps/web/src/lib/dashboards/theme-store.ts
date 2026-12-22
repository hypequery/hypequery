import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { user } from "@/db/auth-schema";
import { cloudDashboardTheme } from "@/db/schema";
import type { DashboardScope } from "./store";
import {
  DEFAULT_DASHBOARD_THEME,
  dashboardThemeInputSchema,
  type DashboardTheme,
  type DashboardThemeInput,
} from "./theme";

/**
 * The project's dashboard theme. Revision 0 is the built-in
 * Default, never saved; saving it creates the row at revision 1.
 */
export async function readDashboardTheme(scope: DashboardScope): Promise<DashboardTheme> {
  const [row] = await db
    .select({
      palette: cloudDashboardTheme.palette,
      custom: cloudDashboardTheme.custom,
      revision: cloudDashboardTheme.revision,
      updatedById: user.id,
      updatedByName: user.name,
      updatedAt: cloudDashboardTheme.updatedAt,
    })
    .from(cloudDashboardTheme)
    .leftJoin(user, eq(user.id, cloudDashboardTheme.updatedByUserId))
    .where(eq(cloudDashboardTheme.projectId, scope.projectId))
    .limit(1);
  if (!row) return DEFAULT_DASHBOARD_THEME;
  // A row from an older palette list reads as Default rather than failing the page.
  const parsed = dashboardThemeInputSchema.safeParse({ palette: row.palette, custom: row.custom });
  return {
    ...(parsed.success ? parsed.data : { palette: "default", custom: null }),
    revision: Number(row.revision),
    updatedBy: row.updatedById ? { id: row.updatedById, name: row.updatedByName ?? "" } : null,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

/**
 * Saves the theme if it is still at `expectedRevision` (0 when never saved).
 * Returns `"stale"` when a teammate saved first.
 */
export async function saveDashboardTheme(
  scope: DashboardScope,
  theme: DashboardThemeInput,
  expectedRevision: number,
  userId: string,
): Promise<DashboardTheme | "stale"> {
  const values = { palette: theme.palette, custom: theme.custom, updatedByUserId: userId };
  const written =
    expectedRevision === 0
      ? await db
          .insert(cloudDashboardTheme)
          .values({
            ...values,
            projectId: scope.projectId,
          })
          .onConflictDoNothing({ target: cloudDashboardTheme.projectId })
          .returning({ id: cloudDashboardTheme.id })
      : await db
          .update(cloudDashboardTheme)
          .set({
            ...values,
            revision: expectedRevision + 1,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(cloudDashboardTheme.projectId, scope.projectId),
              eq(cloudDashboardTheme.revision, expectedRevision),
            ),
          )
          .returning({ id: cloudDashboardTheme.id });
  if (written.length === 0) return "stale";
  return readDashboardTheme(scope);
}
