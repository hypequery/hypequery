import type { ProtocolDatasetQuery } from "@hypequery/protocol";
import { retainedDatasetQuery } from "../../request-logs/semantic-body";
import { REPLAY_LIMITS, type ReplayReport, type ReplayResult } from "./replay-model";
type Answer = { status: number | null; data: unknown[] | null };
const empty: Answer = { status: null, data: null };
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  // Aggregates over parallel reads are not bit-stable; 12 significant digits is.
  if (typeof value === "number" && !Number.isInteger(value))
    return JSON.stringify(Number(value.toPrecision(12)));
  return JSON.stringify(value) ?? "null";
}
/**
 * Rows the query orders the same way may come back in any order, so rows are
 * compared as a multiset within each run of equal sort keys (the whole result
 * when the query has no order).
 */
function normalizeRows(rows: readonly unknown[], orderBy: readonly string[]): string[] {
  const keyOf = (row: unknown) =>
    canonical(
      orderBy.map((field) =>
        row && typeof row === "object" ? (row as Record<string, unknown>)[field] : undefined,
      ),
    );
  const runs: { key: string; values: string[] }[] = [];
  for (const row of rows) {
    const key = keyOf(row);
    const last = runs.at(-1);
    if (last && last.key === key) last.values.push(canonical(row));
    else runs.push({ key, values: [canonical(row)] });
  }
  return runs.flatMap((run) => [run.key, ...run.values.sort()]);
}
/** Recent shapes are already ordered by last use; literals stay on the server. */
export function selectReplayQueries(bodies: readonly unknown[]): ProtocolDatasetQuery[] {
  const seen = new Set<string>(),
    selected: ProtocolDatasetQuery[] = [];
  for (const body of bodies) {
    const query = retainedDatasetQuery(body);
    if (!query) continue;
    const bounded = {
      ...query,
      limit: Math.min(query.limit ?? REPLAY_LIMITS.rows, REPLAY_LIMITS.rows),
      offset: Math.min(query.offset ?? 0, REPLAY_LIMITS.offset),
    };
    const key = canonical(bounded);
    if (seen.has(key)) continue;
    seen.add(key);
    selected.push(bounded);
    if (selected.length === REPLAY_LIMITS.queries) break;
  }
  return selected;
}
async function answer(run: () => Promise<Response>, signal: AbortSignal): Promise<Answer> {
  if (signal.aborted) return empty;
  let abort: () => void = () => {};
  const cancelled = new Promise<Answer>((resolve) => {
    abort = () => resolve(empty);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([
      cancelled,
      (async () => {
        const response = await run();
        if (!response.ok) return { status: response.status, data: null };
        const body: unknown = await response.json();
        const data =
          body && typeof body === "object" && "data" in body && Array.isArray(body.data)
            ? body.data.slice(0, REPLAY_LIMITS.rows)
            : null;
        return { status: response.status, data };
      })(),
    ]);
  } catch {
    return empty;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
/** One shared deadline; no retries and no work begins after cancellation. */
export async function compareReplayQueries(
  queries: readonly ProtocolDatasetQuery[],
  invoke: (
    query: ProtocolDatasetQuery,
    side: "published" | "draft",
    signal: AbortSignal,
  ) => Promise<Response>,
  signal: AbortSignal,
): Promise<ReplayReport> {
  const selected = selectReplayQueries(queries),
    results: ReplayResult[] = [];
  for (const query of selected) {
    if (signal.aborted) break;
    const published = await answer(() => invoke(query, "published", signal), signal);
    const draft = await answer(() => invoke(query, "draft", signal), signal);
    const orderBy = (query.orderBy ?? []).map((order) => order.field);
    // A full page can be any subset of a larger result: no deterministic order is added.
    const pageSize = query.limit ?? REPLAY_LIMITS.rows;
    const full = (data: unknown[] | null) => data !== null && data.length >= pageSize;
    results.push({
      dataset: query.dataset,
      published: { status: published.status, rows: published.data?.length ?? null },
      draft: { status: draft.status, rows: draft.data?.length ?? null },
      outcome:
        published.data === null || draft.data === null
          ? "not-compared"
          : full(published.data) || full(draft.data)
            ? "truncated"
            : canonical(normalizeRows(published.data, orderBy)) ===
                canonical(normalizeRows(draft.data, orderBy))
              ? "same"
              : "different",
    });
  }
  return { results, selected: selected.length, stopped: signal.aborted };
}
