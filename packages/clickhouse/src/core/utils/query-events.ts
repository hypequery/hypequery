import type { CacheStatus } from '../cache/types.js';
import { logger, type QueryLog } from './logger.js';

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
function emit(onQuery: QueryEventHandler, event: QueryEvent): void {
  try {
    const result: unknown = onQuery(event);
    if (result instanceof Promise) result.catch(reportHandlerFailure);
  } catch (error) {
    reportHandlerFailure(error);
  }
}

function toQueryEvent(log: QueryLog): QueryEvent {
  return {
    status: log.status,
    sql: log.query,
    startTime: log.startTime,
    ...(log.endTime !== undefined ? { endTime: log.endTime } : {}),
    ...(log.duration !== undefined ? { durationMs: log.duration } : {}),
    ...(log.rowCount !== undefined ? { rowCount: log.rowCount } : {}),
    ...(log.queryId ? { queryId: log.queryId } : {}),
    ...(log.error !== undefined ? { error: log.error } : {}),
    ...(log.cacheStatus
      ? {
        cache: {
          status: log.cacheStatus,
          ...(log.cacheKey !== undefined ? { key: log.cacheKey } : {}),
          ...(log.cacheMode !== undefined ? { mode: log.cacheMode } : {}),
          ...(log.cacheAgeMs !== undefined ? { ageMs: log.cacheAgeMs } : {}),
        },
      }
      : {}),
  };
}

/** Reports a builder query or insert to the deprecated logger and to `onQuery`. */
export function recordQuery(log: QueryLog, onQuery: QueryEventHandler | undefined): void {
  logger.logQuery(log);
  if (onQuery) emit(onQuery, toQueryEvent(log));
}

/** Runs a statement that has no builder, reporting it to `onQuery`. */
export async function observeStatement<T>(
  onQuery: QueryEventHandler | undefined,
  sql: string | undefined,
  queryId: string | undefined,
  run: () => Promise<T>,
): Promise<T> {
  if (!onQuery || typeof sql !== 'string') return run();
  const startTime = Date.now();
  const base = { sql, startTime, ...(queryId ? { queryId } : {}) };
  const finished = () => {
    const endTime = Date.now();
    return { ...base, endTime, durationMs: endTime - startTime };
  };
  emit(onQuery, { status: 'started', ...base });
  try {
    const result = await run();
    emit(onQuery, {
      status: 'completed',
      ...finished(),
      ...(Array.isArray(result) ? { rowCount: result.length } : {}),
    });
    return result;
  } catch (error) {
    emit(onQuery, { status: 'error', ...finished(), error });
    throw error;
  }
}
