/** A connection opened outside the pool, only to cancel another backend's statement. */
export interface PgCancelClientLike {
  connect(): Promise<unknown>;
  query(text: string, values?: unknown[]): Promise<unknown>;
  end(): Promise<unknown>;
}

/** What a node-postgres `Pool` exposes for opening a connection of its own kind. */
export interface PgCancelSource {
  /** The pool's client class (`pg.Pool#Client`). */
  readonly Client?: new (config: object) => PgCancelClientLike;
  /** The pool's connection settings (`pg.Pool#options`). */
  readonly options?: object;
}

const CANCEL_TIMEOUT_MS = 5_000;

/**
 * Cancel *processID*'s running statement over a new connection built from the
 * pool's own settings, so a pool with no free connection cannot hold it up.
 * Best effort: resolves, never rejects, within a few seconds.
 */
export async function cancelBackendOutsidePool(source: PgCancelSource, processID: number | null | undefined): Promise<void> {
  if (typeof processID !== 'number' || typeof source.Client !== 'function' || !source.options) return;
  const canceller = new source.Client(source.options);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attempt = (async () => {
    await canceller.connect();
    await canceller.query('SELECT pg_cancel_backend($1)', [processID]);
  })();
  try {
    await Promise.race([attempt, new Promise(resolve => { timer = setTimeout(resolve, CANCEL_TIMEOUT_MS); })]);
  } catch {
    // The statement may already have finished; the query's own error path reports.
  } finally {
    clearTimeout(timer);
    attempt.catch(() => {});
    canceller.end().catch(() => {});
  }
}
