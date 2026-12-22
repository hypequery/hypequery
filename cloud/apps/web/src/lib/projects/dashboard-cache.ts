import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { projects } from "@/db/schema";
import { protocolNameOfTarget } from "./protocol-target";

/** The longest a project may keep dashboard results: a day, as the tile cache allows. */
export const MAX_DASHBOARD_CACHE_SECONDS = 86_400;

/** A valid setting: null for the default, or whole seconds from 0 (off) to a day. */
export function isDashboardCacheSeconds(value: unknown): value is number | null {
  return (
    value === null ||
    (typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 0 &&
      value <= MAX_DASHBOARD_CACHE_SECONDS)
  );
}

/**
 * How long this project's dashboard tiles keep their results, in seconds, for
 * every dataset (Settings › Dashboards). Null when the project uses the default.
 */
export async function readDashboardCacheSeconds(
  target: ProtocolDeploymentReleaseTarget,
): Promise<number | null> {
  const protocolName = protocolNameOfTarget(target);
  if (!protocolName) return null;
  const [row] = await db
    .select({ seconds: projects.dashboardCacheSeconds })
    .from(projects)
    .where(eq(projects.protocolName, protocolName))
    .limit(1);
  return row?.seconds ?? null;
}

export async function saveDashboardCacheSeconds(projectId: string, seconds: number | null) {
  if (!isDashboardCacheSeconds(seconds)) throw new Error("Invalid dashboard cache seconds.");
  await db
    .update(projects)
    .set({ dashboardCacheSeconds: seconds })
    .where(eq(projects.id, projectId));
}
