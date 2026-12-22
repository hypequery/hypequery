import { cancelBackendOutsidePool } from './cancel-backend.js';
import type { PgClientLike, PgPoolLike } from './pg-driver.js';
import { resultValueTypes } from './result-values.js';
import { assertPlanCost } from './plan-cost.js';
import { toGuardError } from '../dialect/guard-errors.js';

const CURSOR = '_hq_stream';

/**
 * How long a stream's transaction may sit idle between batches (a consumer
 * that stopped reading) before the server ends it. A streamed read holds a
 * snapshot, which on a primary holds back vacuum; this bounds that.
 */
export const STREAM_IDLE_TIMEOUT_MS = 60_000;

export interface CursorStreamOptions {
  readonly pool: PgPoolLike;
  /** The transaction's opening statements (`BEGIN …; SET LOCAL …`). */
  readonly begin: string;
  readonly sql: string;
  readonly parameters: readonly unknown[];
  readonly batchRows: number;
  readonly abortSignal?: AbortSignal;
  /** Refuse the statement when its planner cost estimate exceeds this. */
  readonly maxPlanCost?: number;
}

/**
 * Stream *sql*'s rows through a server-side cursor, one `FETCH` per pull, so
 * at most one batch is in memory. The connection is held, inside one
 * transaction, until the last batch is read (then committed, as `query()`
 * commits), the reader cancels, or the signal aborts. The statement opens
 * before this resolves, so a bad query rejects here instead of erroring the
 * stream.
 */
export async function openCursorStream<T>(options: CursorStreamOptions): Promise<ReadableStream<T[]>> {
  const { pool, abortSignal } = options;
  abortSignal?.throwIfAborted();
  const client = await pool.connect();
  let finished = false;
  let controller: ReadableStreamDefaultController<T[]> | undefined;

  /** Is a FETCH on the wire? A reader that cancels then must not queue behind it. */
  let fetching = false;

  /**
   * End the transaction and return the connection, once: committed after the
   * last batch (as `query()` commits), rolled back on a failure or an idle
   * cancel, or discarded after a server-side cancel when a statement is running.
   */
  const finish = async (ending: 'commit' | 'rollback' | 'discard'): Promise<void> => {
    if (finished) return;
    finished = true;
    abortSignal?.removeEventListener('abort', onAbort);
    // The error listener stays on until the connection is released: a session
    // that drops during the cancel, COMMIT or ROLLBACK still emits `error`,
    // and the pool listens only while the connection is idle in it.
    if (ending === 'discard') {
      try {
        await cancelBackendOutsidePool(pool, client.processID);
      } finally {
        client.release(true);
        client.removeListener?.('error', onClientError);
      }
      return;
    }
    try {
      await client.query(ending === 'commit' ? 'COMMIT' : 'ROLLBACK');
      client.release();
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      client.release(failure);
      if (ending === 'commit') throw failure;
    } finally {
      client.removeListener?.('error', onClientError);
    }
  };
  // The running FETCH is cancelled on the server and the connection never
  // returns to the pool, so the cancel can't reach a later caller's statement.
  const onAbort = () => {
    void finish('discard').then(() => controller?.error(abortSignal?.reason));
  };
  // Between pulls no query is pending, so a dropped session (the idle
  // timeout, a terminated backend) arrives as a client `error` event. Fail
  // the stream and drop the dead connection instead of letting it go uncaught.
  const onClientError = (error: Error) => {
    if (finished) return;
    finished = true;
    abortSignal?.removeEventListener('abort', onAbort);
    client.release(error);
    client.removeListener?.('error', onClientError);
    controller?.error(toGuardError(error));
  };
  client.on?.('error', onClientError);
  /** Has a statement gone to the server? Only then is there anything to cancel. */
  let sent = false;

  try {
    abortSignal?.addEventListener('abort', onAbort, { once: true });
    // An abort while waiting for a connection fired before the listener existed.
    abortSignal?.throwIfAborted();
    sent = true;
    await client.query(options.begin);
    if (options.maxPlanCost !== undefined) await assertPlanCost(client, options.sql, options.parameters, options.maxPlanCost);
    // A cursor admits exactly one SELECT or VALUES, as the buffered path does.
    await client.query({
      text: `DECLARE ${CURSOR} NO SCROLL CURSOR FOR ${options.sql}`,
      values: [...options.parameters],
      queryMode: 'extended',
    });
    abortSignal?.throwIfAborted();
  } catch (error) {
    const aborted = abortSignal?.aborted ?? false;
    await finish(aborted && sent ? 'discard' : 'rollback');
    throw aborted ? abortSignal?.reason ?? error : toGuardError(error);
  }

  return new ReadableStream<T[]>({
    start(streamController) {
      controller = streamController;
    },
    async pull(streamController) {
      if (finished) return;
      let rows: unknown[];
      fetching = true;
      try {
        ({ rows } = await (client as PgClientLike).query({
          text: `FETCH FORWARD ${options.batchRows} FROM ${CURSOR}`,
          types: resultValueTypes,
        }));
      } catch (error) {
        if (finished) return;
        await finish('rollback');
        // A guard raised mid-stream surfaces with its planner message.
        streamController.error(toGuardError(error));
        return;
      } finally {
        fetching = false;
      }
      if (finished) return;
      if (rows.length > 0) streamController.enqueue(rows as T[]);
      if (rows.length < options.batchRows) {
        try {
          await finish('commit');
        } catch (error) {
          streamController.error(toGuardError(error));
          return;
        }
        streamController.close();
      }
    },
    async cancel() {
      // Mid-FETCH, a ROLLBACK would wait for the batch: stop the FETCH instead.
      await finish(fetching ? 'discard' : 'rollback');
    },
  }, { highWaterMark: 0 });
}
