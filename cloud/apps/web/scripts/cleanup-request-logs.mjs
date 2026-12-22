import { pathToFileURL } from "node:url";
import pg from "pg";

export const REQUEST_LOG_RETENTION_DAYS = 7;
export const REQUEST_LOG_DELETE_BATCH_SIZE = 5_000;
/**
 * Every request-history table, on one retention: gateway data requests and
 * assistant turns. Each is keyed by `request_id` and aged by `started_at`.
 */
export const REQUEST_LOG_TABLES = Object.freeze(["gateway_request_log", "assistant_request_log"]);

export function requestLogRetentionCutoff(now = new Date()) {
  return new Date(now.getTime() - REQUEST_LOG_RETENTION_DAYS * 24 * 60 * 60 * 1_000);
}

export async function deleteExpiredRequestLogBatch(
  client,
  cutoff,
  batchSize = REQUEST_LOG_DELETE_BATCH_SIZE,
  table = "gateway_request_log",
) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 10_000) {
    throw new RangeError("Request-log retention batch size must be between 1 and 10,000.");
  }
  // The table name is interpolated, so only a known one is accepted.
  if (!REQUEST_LOG_TABLES.includes(table)) {
    throw new RangeError(`Unknown request-log table: ${table}`);
  }
  const result = await client.query(
    `WITH expired AS (
       SELECT request_id
       FROM ${table}
       WHERE started_at < $1
       ORDER BY started_at ASC, request_id ASC
       LIMIT $2
     )
     DELETE FROM ${table} AS request_log
     USING expired
     WHERE request_log.request_id = expired.request_id
     RETURNING request_log.request_id`,
    [cutoff, batchSize],
  );
  return result.rowCount ?? 0;
}

export async function enforceRequestLogRetention(
  client,
  { now = new Date(), batchSize = REQUEST_LOG_DELETE_BATCH_SIZE } = {},
) {
  const cutoff = requestLogRetentionCutoff(now);
  let deleted = 0;
  for (const table of REQUEST_LOG_TABLES) {
    let batch;
    do {
      batch = await deleteExpiredRequestLogBatch(client, cutoff, batchSize, table);
      deleted += batch;
    } while (batch === batchSize);
  }
  return { cutoff, deleted };
}

async function main() {
  const connectionString = process.env.REQUEST_LOG_RETENTION_DATABASE_URL?.trim();
  if (!connectionString) throw new Error("REQUEST_LOG_RETENTION_DATABASE_URL is required.");

  const pool = new pg.Pool({
    connectionString,
    application_name: "hypequery-request-log-retention",
    max: 1,
  });
  try {
    const result = await enforceRequestLogRetention(pool);
    console.log(
      JSON.stringify({
        event: "request_log_retention_complete",
        cutoff: result.cutoff.toISOString(),
        deleted: result.deleted,
      }),
    );
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
