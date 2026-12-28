import {
  dashboardOfAnswer,
  withAnswer,
  type PinnedAnswer,
} from "@hypequery/embed/internal/dashboard";
import {
  createDashboard,
  readDashboard,
  saveDashboard,
  type DashboardJson,
  type DashboardResult,
} from "@/lib/dashboards/client";

export type { PinnedAnswer };

/**
 * Appends an answer to a dashboard as a tile. A save refused as stale (someone
 * else saved in between) is tried once more on top of their version.
 */
export async function pinToDashboard(
  id: string,
  answer: PinnedAnswer,
): Promise<DashboardResult<DashboardJson>> {
  const read = await readDashboard(id);
  if (!read.ok) return read;
  const saved = await saveDashboard(
    id,
    withAnswer(read.value.document, answer),
    read.value.revision,
  );
  if (saved.ok || saved.status !== 409 || !saved.current) return saved;
  const { current } = saved;
  return saveDashboard(id, withAnswer(current.document, answer), current.revision);
}

/** A new dashboard, titled after the answer, holding it as its first tile. */
export function pinToNewDashboard(answer: PinnedAnswer) {
  return createDashboard(dashboardOfAnswer(answer));
}
