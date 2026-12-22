import { pathToFileURL } from "node:url";
import pg from "pg";

/**
 * Decision 0015 §9 (embedded chat) and 0014 §5 (the app's assistant chats):
 * threads go 90 days after their last activity.
 */
export const EMBED_THREAD_RETENTION_DAYS = 90;
export const EMBED_THREAD_DELETE_BATCH_SIZE = 1_000;

export function embedThreadRetentionCutoff(now = new Date()) {
  return new Date(now.getTime() - EMBED_THREAD_RETENTION_DAYS * 24 * 60 * 60 * 1_000);
}

/**
 * An end user's deleted thread is hidden at once and its transcript
 * removed within a day. The daily message limit counts `embed_message_usage`,
 * not threads, so nothing needs the transcript after it is deleted.
 */
export const DELETED_EMBED_THREAD_GRACE_HOURS = 24;

export function deletedEmbedThreadCutoff(now = new Date()) {
  return new Date(now.getTime() - DELETED_EMBED_THREAD_GRACE_HOURS * 60 * 60 * 1_000);
}

/** Deletes one batch of threads their end user deleted before the cutoff; messages cascade. */
export async function deleteDeletedEmbedThreadBatch(
  client,
  cutoff,
  batchSize = EMBED_THREAD_DELETE_BATCH_SIZE,
) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10_000) {
    throw new RangeError("Thread retention batch size must be between 1 and 10,000.");
  }
  const result = await client.query(
    `WITH deleted AS (
       SELECT id FROM embed_thread
       WHERE deleted_at < $1
       ORDER BY deleted_at ASC, id ASC
       LIMIT $2
     )
     DELETE FROM embed_thread AS thread
     USING deleted
     WHERE thread.id = deleted.id
     RETURNING thread.id`,
    [cutoff, batchSize],
  );
  return result.rowCount ?? 0;
}

/**
 * Literal identifiers only: the thread tables retention may delete from. Turn
 * records (`chat_turn_record`, `chat_turn_event`) reference both by
 * foreign key with ON DELETE CASCADE, so they go with their thread.
 */
export const THREAD_TABLES = Object.freeze(["embed_thread", "assistant_thread"]);

/** Deletes one batch of inactive threads, oldest first; their messages cascade. */
export async function deleteExpiredThreadBatch(
  client,
  cutoff,
  batchSize = EMBED_THREAD_DELETE_BATCH_SIZE,
  table = "embed_thread",
) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10_000) {
    throw new RangeError("Thread retention batch size must be between 1 and 10,000.");
  }
  if (!THREAD_TABLES.includes(table)) throw new RangeError(`Unknown thread table ${table}.`);
  // A Production chat's feedback keeps its number and status but loses what its member sent:
  // their words, question and trace (decision 0014, as `blankThreadsSql` does in the app).
  if (table === "assistant_thread")
    await client.query(
      `WITH expired AS (
         SELECT id FROM assistant_thread
         WHERE last_activity_at < $1
         ORDER BY last_activity_at ASC, id ASC
         LIMIT $2
       ), blanked AS (
         UPDATE answer_feedback SET text = NULL, trace = NULL,
           summary = CASE WHEN summary IS NULL THEN NULL ELSE summary - 'question' END
         WHERE record_id IN (
           SELECT id FROM chat_turn_record WHERE thread_id IN (SELECT id FROM expired)
         )
         RETURNING id
       )
       UPDATE metric_request SET trace_json = NULL
       WHERE trace_json IS NOT NULL AND thread_id IN (SELECT id FROM expired)`,
      [cutoff, batchSize],
    );
  const result = await client.query(
    `WITH expired AS (
       SELECT id FROM ${table}
       WHERE last_activity_at < $1
       ORDER BY last_activity_at ASC, id ASC
       LIMIT $2
     )
     DELETE FROM ${table} AS thread
     USING expired
     WHERE thread.id = expired.id
     RETURNING thread.id`,
    [cutoff, batchSize],
  );
  return result.rowCount ?? 0;
}

/** Daily usage counters are only read for today; older ones go with the threads. */
export async function deleteExpiredUsage(client, cutoff) {
  const result = await client.query(`DELETE FROM embed_message_usage WHERE day < $1::date`, [
    cutoff.toISOString().slice(0, 10),
  ]);
  return result.rowCount ?? 0;
}

export async function enforceEmbedThreadRetention(
  client,
  { now = new Date(), batchSize = EMBED_THREAD_DELETE_BATCH_SIZE } = {},
) {
  const cutoff = embedThreadRetentionCutoff(now);
  const drain = async (table) => {
    let deleted = 0;
    let batch;
    do {
      batch = await deleteExpiredThreadBatch(client, cutoff, batchSize, table);
      deleted += batch;
    } while (batch === batchSize);
    return deleted;
  };
  const threads = await drain("embed_thread");
  const usage = await deleteExpiredUsage(client, cutoff);
  const assistantThreads = await drain("assistant_thread");
  const deletedCutoff = deletedEmbedThreadCutoff(now);
  let deletedThreads = 0;
  let batch;
  do {
    batch = await deleteDeletedEmbedThreadBatch(client, deletedCutoff, batchSize);
    deletedThreads += batch;
  } while (batch === batchSize);
  return { cutoff, threads, usage, assistantThreads, deletedThreads };
}

async function main() {
  const connectionString = process.env.EMBED_THREAD_RETENTION_DATABASE_URL?.trim();
  if (!connectionString) throw new Error("EMBED_THREAD_RETENTION_DATABASE_URL is required.");
  const pool = new pg.Pool({
    connectionString,
    application_name: "hypequery-embed-thread-retention",
    max: 1,
  });
  try {
    const result = await enforceEmbedThreadRetention(pool);
    console.log(
      JSON.stringify({
        event: "embed_thread_retention_complete",
        cutoff: result.cutoff.toISOString(),
        threads: result.threads,
        usage: result.usage,
        assistantThreads: result.assistantThreads,
        deletedThreads: result.deletedThreads,
      }),
    );
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
