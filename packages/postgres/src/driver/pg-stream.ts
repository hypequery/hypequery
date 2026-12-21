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
 * transaction, until the last batch is read, the reader cancels, or the
 * signal aborts. The statement opens before this resolves, so a bad query
 * rejects here instead of erroring the stream.
 */
export async function openCursorStream<T>(options: CursorStreamOptions): Promise<ReadableStream<T[]>> {
  const { pool, abortSignal } = options;
  abortSignal?.throwIfAborted();
  const client = await pool.connect();
  let finished = false;
  let controller: ReadableStreamDefaultController<T[]> | undefined;

  /** Return the connection once: rolled back to the pool, or discarded. */
  const finish = async (discard: boolean): Promise<void> => {
    if (finished) return;
    finished = true;
    abortSignal?.removeEventListener('abort', onAbort);
    if (discard) {
      await cancelBackendOutsidePool(pool, client.processID);
      client.release(true);
      return;
    }
    try {
      await client.query('ROLLBACK');
      client.release();
    } catch (error) {
      client.release(error instanceof Error ? error : new Error(String(error)));
    }
  };
  // The running FETCH is cancelled on the server and the connection never
  // returns to the pool, so the cancel can't reach a later caller's statement.
  const onAbort = () => {
    void finish(true).then(() => controller?.error(abortSignal?.reason));
  };

  try {
    abortSignal?.addEventListener('abort', onAbort, { once: true });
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
    await finish(aborted);
    throw aborted ? abortSignal?.reason ?? error : toGuardError(error);
  }

  return new ReadableStream<T[]>({
    start(streamController) {
      controller = streamController;
    },
    async pull(streamController) {
      if (finished) return;
      try {
        const { rows } = await (client as PgClientLike).query({
          text: `FETCH FORWARD ${options.batchRows} FROM ${CURSOR}`,
          types: resultValueTypes,
        });
        if (finished) return;
        if (rows.length > 0) streamController.enqueue(rows as T[]);
        if (rows.length < options.batchRows) {
          await finish(false);
          streamController.close();
        }
      } catch (error) {
        if (finished) return;
        await finish(false);
        // A guard raised mid-stream surfaces with its planner message.
        streamController.error(toGuardError(error));
      }
    },
    async cancel() {
      await finish(false);
    },
  }, { highWaterMark: 0 });
}
