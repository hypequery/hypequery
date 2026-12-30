import type { CacheStatus } from '../cache/types.js';

/**
 * One step in a statement's life, as `onQuery` receives it. Bound values are
 * never included: `sql` has a placeholder where each one goes. Values written
 * by hand into raw SQL are part of `sql`, and ClickHouse can quote a value back
 * in an `error` message.
 */
export interface QueryEvent {
  status: 'started' | 'completed' | 'error';
  sql: string;
  /** Epoch milliseconds. */
  startTime: number;
  /** Epoch milliseconds. Absent on `started`. */
  endTime?: number;
  /** Absent on `started`. For a stream, the time until it opened. */
  durationMs?: number;
  /** Rows returned or inserted. Absent for streams and commands. */
  rowCount?: number;
  /** The `queryId` the caller passed, or the one an insert was given. */
  queryId?: string;
  error?: unknown;
  /** How the cache took part. Absent for statements that never use it. */
  cache?: {
    status: CacheStatus;
    key?: string;
    mode?: string;
    ageMs?: number;
  };
}

export type QueryEventHandler = (event: QueryEvent) => void;

function reportHandlerFailure(error: unknown): void {
  console.error('[hypequery] onQuery threw; the query was not affected.', error);
}

/** A failing handler must not fail the query it observes. */
export function emitQueryEvent(onQuery: QueryEventHandler | undefined, event: QueryEvent): void {
  if (!onQuery) return;
  try {
    const result: unknown = onQuery(event);
    if (result instanceof Promise) result.catch(reportHandlerFailure);
  } catch (error) {
    reportHandlerFailure(error);
  }
}

interface ObserveOptions<T> {
  cache?: QueryEvent['cache'];
  /** What the result adds to the `completed` event. Rows are counted without it. */
  completed?: (result: T) => Pick<QueryEvent, 'rowCount' | 'queryId'>;
}

/** Runs a statement, reporting to `onQuery` when it starts and when it ends. */
export async function observeStatement<T>(
  onQuery: QueryEventHandler | undefined,
  sql: string | undefined,
  queryId: string | undefined,
  run: () => Promise<T>,
  { cache, completed }: ObserveOptions<T> = {},
): Promise<T> {
  if (!onQuery || typeof sql !== 'string') return run();
  const startTime = Date.now();
  const base = { sql, startTime, ...(queryId ? { queryId } : {}), ...(cache ? { cache } : {}) };
  const finished = () => {
    const endTime = Date.now();
    return { ...base, endTime, durationMs: endTime - startTime };
  };
  emitQueryEvent(onQuery, { status: 'started', ...base });
  try {
    const result = await run();
    const rowCount = Array.isArray(result) ? { rowCount: result.length } : {};
    emitQueryEvent(onQuery, {
      status: 'completed',
      ...finished(),
      ...(completed ? completed(result) : rowCount),
    });
    return result;
  } catch (error) {
    emitQueryEvent(onQuery, { status: 'error', ...finished(), error });
    throw error;
  }
}
