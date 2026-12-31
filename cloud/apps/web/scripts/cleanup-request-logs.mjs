import { pathToFileURL } from "node:url";
import pg from "pg";

import { RETENTION_PERIODS, retentionCutoffSql } from "./retention-periods.mjs";

export const REQUEST_LOG_DELETE_BATCH_SIZE = 5_000;
/**
 * Every request-history table, on one retention: gateway data requests and
 * assistant turns. Each is keyed by `request_id` and aged by `started_at`.
 */
export const REQUEST_LOG_TABLES = Object.freeze(["gateway_request_log", "assistant_request_log"]);

/**
 * Deletes one batch past its organisation's period (`organization_retention`,
 * or the default). It asks project by project, so each lookup is a short read
 * of the (project_id, started_at) index: rows an organisation keeps for longer
 * are never scanned. A row always has a project; both go together.
 */
export async function deleteExpiredRequestLogBatch(
  client,
  now = new Date(),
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
       SELECT log.request_id
       FROM project
       LEFT JOIN organization_retention AS retention
         ON retention.organization_id = project.organization_id
       CROSS JOIN LATERAL (
         SELECT request_id
         FROM ${table}
         WHERE project_id = project.id
           AND started_at < ${retentionCutoffSql(RETENTION_PERIODS.requestLogs)}
         ORDER BY started_at ASC
         LIMIT $2
       ) AS log
       LIMIT $2
     )
     DELETE FROM ${table} AS request_log
     USING expired
     WHERE request_log.request_id = expired.request_id
     RETURNING request_log.request_id`,
    [now, batchSize],
  );
  return result.rowCount ?? 0;
}

export async function enforceRequestLogRetention(
  client,
  { now = new Date(), batchSize = REQUEST_LOG_DELETE_BATCH_SIZE } = {},
) {
  let deleted = 0;
  for (const table of REQUEST_LOG_TABLES) {
    let batch;
    do {
      batch = await deleteExpiredRequestLogBatch(client, now, batchSize, table);
      deleted += batch;
    } while (batch === batchSize);
  }
  return { deleted };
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
