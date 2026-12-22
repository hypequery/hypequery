/**
 * Leasing and updating `csv_upload` jobs. The ingest worker's
 * Postgres role has SELECT and UPDATE on `csv_upload` and `upload_store` and
 * nothing else, so every statement here is a SELECT or an UPDATE.
 *
 * Every update after the lease is guarded by `lease_owner`, so a worker
 * whose lease expired (and was taken over) can't overwrite the new holder,
 * and by status, so a delete that arrives mid-load wins.
 */

export interface IngestSql {
  query<T = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: T[]; rowCount?: number | null }>;
}

/**
 * `load_into` is an append or replace. It is a kind of its own so a
 * worker from before append and replace, which leases only queued `load` rows, never takes
 * one: it would read the row as a new table of its own.
 */
export type UploadJobKind = "load" | "load_into" | "drop_project";
/** `new` creates a table; `append` and `replace` rewrite the target row's. */
export type UploadJobMode = "new" | "append" | "replace";
export type UploadJobStatus =
  "awaiting_upload" | "queued" | "loading" | "loaded" | "failed" | "dropping" | "dropped";

export interface UploadColumnSummary {
  readonly name: string;
  readonly source: string;
  readonly type: string;
  readonly asText: boolean;
  readonly textReason?: string;
  /** Dates read month first; appends to the table read them the same way. */
  readonly monthFirst?: boolean;
  /** A date column's order, recorded for newer tables; absent on older ones. */
  readonly dateOrder?: "dayFirst" | "monthFirst" | "none";
}

export interface UploadJob {
  readonly id: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly storeId: string;
  readonly kind: UploadJobKind;
  readonly mode: UploadJobMode;
  /** For `append` and `replace`: the `new` row that owns the table. */
  readonly targetUploadId: string | null;
  readonly status: UploadJobStatus;
  readonly filename: string | null;
  readonly format: "CSV" | "TSV" | null;
  readonly objectKey: string | null;
  readonly asText: boolean;
  readonly tableName: string | null;
  readonly columns: readonly UploadColumnSummary[] | null;
  readonly readerPasswordSha256: string | null;
  readonly readerPasswordSalt: string | null;
  readonly attempts: number;
}

const COLUMNS = `id, organization_id AS "organizationId", project_id AS "projectId",
  store_id AS "storeId", kind, mode, target_upload_id AS "targetUploadId", status, filename, format, object_key AS "objectKey",
  as_text AS "asText", table_name AS "tableName", columns,
  reader_password_sha256 AS "readerPasswordSha256", reader_password_salt AS "readerPasswordSalt",
  attempts`;

/**
 * Takes the next due job: a queued load, a load whose worker's lease expired,
 * or a drop nobody holds. `FOR UPDATE SKIP LOCKED` lets several workers poll
 * at once without taking the same row.
 */
export async function leaseNextJob(
  sql: IngestSql,
  owner: string,
  leaseMs: number,
): Promise<UploadJob | null> {
  const { rows } = await sql.query<UploadJob>(
    `UPDATE csv_upload
        SET status = CASE WHEN status = 'queued' THEN 'loading' ELSE status END,
            lease_owner = $1,
            lease_expires_at = now() + make_interval(secs => $2::double precision / 1000),
            attempts = attempts + 1,
            updated_at = now()
      WHERE id = (
        SELECT id FROM csv_upload
         WHERE next_attempt_at <= now()
           AND (
             (status = 'queued' AND kind IN ('load', 'load_into'))
             OR (status IN ('loading', 'dropping')
                 AND (lease_expires_at IS NULL OR lease_expires_at < now()))
           )
         ORDER BY next_attempt_at, created_at
         LIMIT 1
         FOR UPDATE SKIP LOCKED
      )
      RETURNING ${COLUMNS}`,
    [owner, leaseMs],
  );
  return rows[0] ?? null;
}

/**
 * Milliseconds until the next job `leaseNextJob` could take comes due (0 when
 * one is due now), or null when none is waiting. A job another worker holds
 * counts from when its lease runs out. The idle exit uses it so a retry
 * backing off for a minute or two isn't left for the next scheduled start.
 */
export async function nextJobDueInMs(sql: IngestSql): Promise<number | null> {
  // The aggregate always returns one row: NULL for an empty queue. Clamp to 0
  // here and not with GREATEST(0, …), which ignores NULL in Postgres and would
  // turn "nothing waiting" into "due now", so the worker never went idle.
  const { rows } = await sql.query<{ ms: string | number | null }>(
    `SELECT (EXTRACT(EPOCH FROM min(
              CASE WHEN status = 'queued' THEN next_attempt_at
                   ELSE GREATEST(next_attempt_at, COALESCE(lease_expires_at, next_attempt_at))
              END) - now()) * 1000)::bigint AS ms
       FROM csv_upload
      WHERE (status = 'queued' AND kind IN ('load', 'load_into'))
         OR status IN ('loading', 'dropping')`,
  );
  const ms = rows[0]?.ms;
  return ms === null || ms === undefined ? null : Math.max(0, Number(ms));
}

/** Keeps a long job's lease alive. False when the lease was lost. */
export async function renewLease(sql: IngestSql, job: UploadJob, owner: string, leaseMs: number) {
  const { rows } = await sql.query(
    `UPDATE csv_upload
        SET lease_expires_at = now() + make_interval(secs => $3::double precision / 1000)
      WHERE id = $1 AND lease_owner = $2
      RETURNING id`,
    [job.id, owner, leaseMs],
  );
  return rows.length > 0;
}

/** The table an append or replace loads into, as its owning row recorded it. */
export interface TargetTable {
  readonly tableName: string;
  readonly columns: readonly UploadColumnSummary[];
}

/** SQL: the lock on row `t` is held, by a job still queued or loading. */
const LOCK_HELD = `EXISTS (SELECT 1 FROM csv_upload o
  WHERE o.id = t.table_lock_owner AND o.status IN ('queued', 'loading'))`;

/**
 * Locks the target row's table for this job: a compare-and-set on the row,
 * so only one append or replace rewrites a table at a time. The holder is the
 * job's ID and the lock lasts while that job is queued or loading, so a retry
 * (on any worker, after any crash) takes it again and nobody else rewrites
 * the table in between. `busy` while another job holds it; `missing` when the
 * target is gone, not loaded, or in another project.
 */
export async function lockTargetTable(
  sql: IngestSql,
  job: UploadJob,
): Promise<TargetTable | "busy" | "missing"> {
  if (!job.targetUploadId) return "missing";
  const { rows } = await sql.query<{
    tableName: string | null;
    columns: UploadColumnSummary[] | null;
  }>(
    `UPDATE csv_upload t
        SET table_lock_owner = $2
      WHERE t.id = $1 AND t.project_id = $3 AND t.kind = 'load' AND t.mode = 'new'
        AND t.status = 'loaded'
        AND (t.table_lock_owner IS NULL OR t.table_lock_owner = $2 OR NOT ${LOCK_HELD})
      RETURNING t.table_name AS "tableName", t.columns`,
    [job.targetUploadId, job.id, job.projectId],
  );
  const row = rows[0];
  if (row) {
    return row.tableName && row.columns?.length
      ? { tableName: row.tableName, columns: row.columns }
      : "missing";
  }
  const { rows: present } = await sql.query(
    `SELECT id FROM csv_upload
      WHERE id = $1 AND project_id = $2 AND kind = 'load' AND mode = 'new' AND status = 'loaded'`,
    [job.targetUploadId, job.projectId],
  );
  return present.length ? "busy" : "missing";
}

/** Lets go of the target table's lock, if this job holds it. */
export async function unlockTargetTable(sql: IngestSql, job: UploadJob) {
  if (!job.targetUploadId) return;
  await sql.query(
    `UPDATE csv_upload SET table_lock_owner = NULL WHERE id = $1 AND table_lock_owner = $2`,
    [job.targetUploadId, job.id],
  );
}

/** Whether an append or replace holds this row's table; its drop waits for it. */
export async function tableLockedByOther(sql: IngestSql, job: UploadJob) {
  const { rows } = await sql.query(
    `SELECT t.id FROM csv_upload t WHERE t.id = $1 AND ${LOCK_HELD}`,
    [job.id],
  );
  return rows.length > 0;
}

/** Lets go of a job without changing it, so its next state is picked up at once. */
export async function releaseLease(sql: IngestSql, job: UploadJob, owner: string) {
  await sql.query(
    `UPDATE csv_upload SET lease_owner = NULL, lease_expires_at = NULL, updated_at = now()
      WHERE id = $1 AND lease_owner = $2`,
    [job.id, owner],
  );
}

/** Saves the table name and columns before `CREATE`, so a retry reuses them. */
export async function assignTable(
  sql: IngestSql,
  job: UploadJob,
  owner: string,
  table: string,
  columns: readonly UploadColumnSummary[],
) {
  const { rows } = await sql.query(
    `UPDATE csv_upload SET table_name = $3, columns = $4::jsonb, updated_at = now()
      WHERE id = $1 AND lease_owner = $2 AND status = 'loading'
      RETURNING id`,
    [job.id, owner, table, JSON.stringify(columns)],
  );
  return rows.length > 0;
}

/**
 * `rowCount` is the rows this file loaded. For an append or replace,
 * `tableRows` is the table's total, saved on the target row in the same
 * statement, which also lets go of the table's lock.
 */
export async function markLoaded(
  sql: IngestSql,
  job: UploadJob,
  owner: string,
  result: { readonly rowCount: number; readonly tableRows?: number },
) {
  const { rows } = await sql.query(
    `WITH done AS (
       UPDATE csv_upload
          SET status = 'loaded', row_count = $3, loaded_at = now(), object_key = NULL,
              error_code = NULL, error_message = NULL,
              lease_owner = NULL, lease_expires_at = NULL, updated_at = now()
        WHERE id = $1 AND lease_owner = $2 AND status = 'loading'
        RETURNING id, target_upload_id
     ), target AS (
       UPDATE csv_upload t
          SET row_count = $4, table_lock_owner = NULL, updated_at = now()
         FROM done
        WHERE $4::bigint IS NOT NULL AND t.id = done.target_upload_id
          AND t.table_lock_owner = done.id
        RETURNING t.id
     )
     SELECT id FROM done`,
    [job.id, owner, result.rowCount, result.tableRows ?? null],
  );
  return rows.length > 0;
}

/**
 * A failure the user sees. The object is kept so "retry as text" can load
 * it again; the lifecycle rule removes it after a day.
 */
export async function markFailed(
  sql: IngestSql,
  job: UploadJob,
  owner: string,
  error: { readonly code: string; readonly message: string },
) {
  const { rows } = await sql.query(
    `UPDATE csv_upload
        SET status = 'failed', error_code = $3, error_message = $4,
            lease_owner = NULL, lease_expires_at = NULL, updated_at = now()
      WHERE id = $1 AND lease_owner = $2 AND status = 'loading'
      RETURNING id`,
    [job.id, owner, error.code, error.message.slice(0, 500)],
  );
  return rows.length > 0;
}

/**
 * A transient failure: back in the queue (or still dropping) after `delayMs`.
 * `waiting` is a job that never ran because it is waiting its turn: the lease
 * counted an attempt, and this gives it back, so a wait can't use them up.
 */
export async function retryLater(
  sql: IngestSql,
  job: UploadJob,
  owner: string,
  delayMs: number,
  { waiting = false }: { readonly waiting?: boolean } = {},
) {
  const { rows } = await sql.query(
    `UPDATE csv_upload
        SET status = CASE WHEN status = 'loading' THEN 'queued' ELSE status END,
            next_attempt_at = now() + make_interval(secs => $3::double precision / 1000),${
              waiting ? "\n            attempts = GREATEST(attempts - 1, 0)," : ""
            }
            lease_owner = NULL, lease_expires_at = NULL, updated_at = now()
      WHERE id = $1 AND lease_owner = $2
      RETURNING id`,
    [job.id, owner, delayMs],
  );
  return rows.length > 0;
}

/**
 * Marks a dropped row `dropped`. A `new` row takes the appends and replaces
 * of its table with it: their rows went with the table. Their objects are
 * deleted first (`dependentObjectKeys`).
 */
export async function markDropped(sql: IngestSql, job: UploadJob, owner: string) {
  const { rows } = await sql.query(
    `WITH done AS (
       UPDATE csv_upload
          SET status = 'dropped', object_key = NULL,
              lease_owner = NULL, lease_expires_at = NULL, updated_at = now()
        WHERE id = $1 AND lease_owner = $2 AND status = 'dropping'
        RETURNING id, mode
     ), dependents AS (
       UPDATE csv_upload d
          SET status = 'dropped', object_key = NULL, updated_at = now()
         FROM done
        WHERE done.mode = 'new' AND d.target_upload_id = done.id
          AND d.status IN ('awaiting_upload', 'queued', 'loaded', 'failed')
        RETURNING d.id
     )
     SELECT id FROM done`,
    [job.id, owner],
  );
  return rows.length > 0;
}

/** The objects still held by appends and replaces of a `new` row's table. */
export async function dependentObjectKeys(sql: IngestSql, job: UploadJob) {
  const { rows } = await sql.query<{ objectKey: string }>(
    `SELECT object_key AS "objectKey" FROM csv_upload
      WHERE target_upload_id = $1 AND object_key IS NOT NULL
        AND status IN ('awaiting_upload', 'queued', 'loaded', 'failed')`,
    [job.id],
  );
  return rows.map((row) => row.objectKey);
}

/**
 * Table names other rows of the project hold, so two files never share one.
 * Appends and replaces hold no name of their own: their target's row does.
 */
export async function assignedTableNames(sql: IngestSql, job: UploadJob) {
  const { rows } = await sql.query<{ tableName: string }>(
    `SELECT table_name AS "tableName" FROM csv_upload
      WHERE project_id = $1 AND id <> $2 AND table_name IS NOT NULL AND status <> 'dropped'
        AND mode = 'new'`,
    [job.projectId, job.id],
  );
  return rows.map((row) => row.tableName);
}

/** Whether the project is being deleted; its loads stop. */
export async function projectDropPending(sql: IngestSql, projectId: string) {
  const { rows } = await sql.query(
    `SELECT id FROM csv_upload
      WHERE project_id = $1 AND kind = 'drop_project' AND status = 'dropping' LIMIT 1`,
    [projectId],
  );
  return rows.length > 0;
}

/** The project's objects still in the bucket, for a project drop. */
export async function projectObjectKeys(sql: IngestSql, projectId: string) {
  const { rows } = await sql.query<{ objectKey: string }>(
    `SELECT object_key AS "objectKey" FROM csv_upload
      WHERE project_id = $1 AND object_key IS NOT NULL`,
    [projectId],
  );
  return rows.map((row) => row.objectKey);
}

/** Other workers mid-load on the project; a project drop waits for them. */
export async function liveProjectLoads(sql: IngestSql, job: UploadJob) {
  const { rows } = await sql.query(
    `SELECT id FROM csv_upload
      WHERE project_id = $1 AND id <> $2 AND status = 'loading' AND lease_expires_at > now()`,
    [job.projectId, job.id],
  );
  return rows.length;
}

/** After `DROP DATABASE`: every row of the project, this one included, is gone. */
export async function markProjectDropped(sql: IngestSql, job: UploadJob, owner: string) {
  await sql.query(
    `UPDATE csv_upload
        SET status = 'dropped', object_key = NULL,
            lease_owner = CASE WHEN id = $2 THEN NULL ELSE lease_owner END,
            lease_expires_at = CASE WHEN id = $2 THEN NULL ELSE lease_expires_at END,
            updated_at = now()
      WHERE project_id = $1 AND status <> 'dropped'
        AND (id <> $2 OR lease_owner = $3)`,
    [job.projectId, job.id, owner],
  );
}
