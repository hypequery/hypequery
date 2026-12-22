import { isMaxQuerySeconds, MAX_MAX_QUERY_SECONDS } from "@hypequery-app/execution-contract";

/**
 * A project's maximum query time, as the gateway needs it: to wait for
 * the executor as long as the executor will run the query, and no longer.
 *
 * The executor reads the connection itself on every request; this copy only
 * decides how long the web tier waits for its answer, so it is cached briefly
 * per process. Saving the setting clears this process's entry; other
 * instances catch up within `CACHE_TTL_MS`.
 */
const CACHE_TTL_MS = 30_000;
const MAX_CACHED_PROJECTS = 1_000;

const cache = new Map<string, { readonly seconds: number | null; readonly expiresAt: number }>();

/**
 * The connection's maximum query time in seconds, or null for the default.
 * When it can't be read, the longest the app allows: waiting too long for an
 * executor that will answer at its own deadline is better than cutting a
 * query off that it is still running.
 */
export async function connectionMaxQuerySeconds(
  projectId: string,
  now = Date.now(),
): Promise<number | null> {
  const cached = cache.get(projectId);
  if (cached && cached.expiresAt > now) return cached.seconds;
  let seconds: number | null;
  try {
    const stored = await readMaxQuerySeconds(projectId);
    seconds = isMaxQuerySeconds(stored) ? stored : null;
  } catch {
    return MAX_MAX_QUERY_SECONDS;
  }
  cache.delete(projectId);
  cache.set(projectId, { seconds, expiresAt: now + CACHE_TTL_MS });
  while (cache.size > MAX_CACHED_PROJECTS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return seconds;
}

/** After the setting is saved, so this process waits for the new limit at once. */
export function forgetConnectionMaxQuerySeconds(projectId: string): void {
  cache.delete(projectId);
}

/** Read here rather than through `lib/clickhouse`, which itself imports this layer. */
async function readMaxQuerySeconds(projectId: string): Promise<number | null> {
  const [{ db }, { clickHouseConnections }, { eq }] = await Promise.all([
    import("@/db"),
    import("@/db/schema"),
    import("drizzle-orm"),
  ]);
  const rows = await db
    .select({ maxQuerySeconds: clickHouseConnections.maxQuerySeconds })
    .from(clickHouseConnections)
    .where(eq(clickHouseConnections.projectId, projectId))
    .limit(1);
  return rows[0]?.maxQuerySeconds ?? null;
}
