import type { QueryStatistics } from '../adapters/database-adapter.js';

/** Lower case: Node lower-cases response headers and `fetch` headers match any case. */
const SUMMARY_HEADER = 'x-clickhouse-summary';

/**
 * Makes ClickHouse finish the query before it sends headers. Without it the
 * summary holds only what was read before the first rows went out. It is an
 * HTTP parameter, not a setting, so `readonly = 1` users may send it.
 */
export const EXACT_SUMMARY_SETTINGS = { wait_end_of_query: 1 } as const;

function toCount(value: unknown): number | undefined {
  const count = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  return Number.isFinite(count) ? count : undefined;
}

/** Reads the `X-ClickHouse-Summary` header, or returns undefined when it is absent or unreadable. */
export function readQueryStatistics(
  headers: Readonly<Record<string, string | string[] | undefined>> | undefined,
  queryId: string | undefined,
): QueryStatistics | undefined {
  const header = headers?.[SUMMARY_HEADER];
  if (typeof header !== 'string') return undefined;
  let summary: Record<string, unknown>;
  try {
    summary = JSON.parse(header) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const readRows = toCount(summary?.read_rows);
  const readBytes = toCount(summary?.read_bytes);
  if (readRows === undefined || readBytes === undefined) return undefined;
  // Not every server version sends it.
  const elapsedNs = toCount(summary.elapsed_ns);
  return {
    readRows,
    readBytes,
    ...(elapsedNs === undefined ? {} : { elapsedMs: elapsedNs / 1e6 }),
    ...(queryId ? { queryId } : {}),
  };
}

/** Hands statistics to the caller. A throwing callback is logged; it never fails a query that succeeded. */
export function reportQueryStatistics(
  callback: (statistics: QueryStatistics) => void,
  statistics: QueryStatistics | undefined,
): void {
  if (!statistics) return;
  try {
    callback(statistics);
  } catch (error) {
    console.error('[hypequery] onStatistics callback failed', error);
  }
}
