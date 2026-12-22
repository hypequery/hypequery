import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";

import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { databaseDriver, db } from "@/db";
import {
  csvUploads,
  encryptedSecrets,
  uploadStores,
  type CsvUploadKind,
  type CsvUploadMode,
  type CsvUploadStatus,
} from "@/db/schema";
import {
  uploadReaderSecretId,
  type SealedUploadReaderSecret,
} from "@/lib/clickhouse/connection-store";
import { wakeIngest } from "./wake-ingest";

/**
 * A file's row, as opposed to a project drop: `load` makes a table, and
 * `load_into` appends to one or replaces its rows.
 */
const FILE_KINDS = ["load", "load_into"] as const satisfies readonly CsvUploadKind[];
const isFile = () => inArray(csvUploads.kind, [...FILE_KINDS]);

/** Rows that hold, or will hold, a table: what counts against a project's caps. */
export const LIVE_LOAD_STATUSES: readonly CsvUploadStatus[] = [
  "awaiting_upload",
  "queued",
  "loading",
  "loaded",
];

export type UploadStoreChoice = { readonly id: string; readonly host: string };

/** The store the project already uses, else the open store with the fewest databases. */
export async function pickUploadStore(projectId: string): Promise<UploadStoreChoice | null> {
  const existing = await db
    .select({ id: uploadStores.id, host: uploadStores.host })
    .from(csvUploads)
    .innerJoin(uploadStores, eq(csvUploads.storeId, uploadStores.id))
    .where(and(eq(csvUploads.projectId, projectId), isFile(), ne(csvUploads.status, "dropped")))
    .orderBy(asc(csvUploads.createdAt))
    .limit(1);
  if (existing[0]) return existing[0];
  const open = await db
    .select({ id: uploadStores.id, host: uploadStores.host })
    .from(uploadStores)
    .where(
      and(
        eq(uploadStores.status, "open"),
        sql`${uploadStores.databaseCount} < ${uploadStores.maxDatabases}`,
        sql`${uploadStores.tableCount} < ${uploadStores.maxTables}`,
      ),
    )
    .orderBy(asc(uploadStores.databaseCount), asc(uploadStores.createdAt))
    .limit(1);
  return open[0] ?? null;
}

/** `tables` counts only files that create one; appends and replaces reuse theirs. */
export async function projectUploadUsage(projectId: string) {
  const rows = await db
    .select({
      tables: sql<number>`(count(*) FILTER (WHERE ${csvUploads.mode} = 'new'))::int`,
      bytes: sql<number>`coalesce(sum(${csvUploads.sizeBytes}), 0)::bigint`,
    })
    .from(csvUploads)
    .where(
      and(
        eq(csvUploads.projectId, projectId),
        isFile(),
        inArray(csvUploads.status, [...LIVE_LOAD_STATUSES]),
      ),
    );
  return { tables: Number(rows[0]?.tables ?? 0), bytes: Number(rows[0]?.bytes ?? 0) };
}

export async function organizationDailyUsage(organizationId: string, now = new Date()) {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const rows = await db
    .select({
      files: sql<number>`count(*)::int`,
      bytes: sql<number>`coalesce(sum(${csvUploads.sizeBytes}), 0)::bigint`,
    })
    .from(csvUploads)
    .where(
      and(eq(csvUploads.organizationId, organizationId), isFile(), gt(csvUploads.createdAt, since)),
    );
  return { files: Number(rows[0]?.files ?? 0), bytes: Number(rows[0]?.bytes ?? 0) };
}

/**
 * The project's current reader: the hash the worker provisions and the sealed
 * secret. Only a row naming the reader's own secret counts, never the
 * project's customer credential.
 */
export async function projectReaderCredential(projectId: string) {
  const rows = await db
    .select({
      sha256: csvUploads.readerPasswordSha256,
      salt: csvUploads.readerPasswordSalt,
      secretId: csvUploads.readerSecretId,
    })
    .from(csvUploads)
    .where(
      and(
        eq(csvUploads.projectId, projectId),
        isFile(),
        ne(csvUploads.status, "dropped"),
        isNotNull(csvUploads.readerPasswordSha256),
        eq(csvUploads.readerSecretId, uploadReaderSecretId(projectId)),
      ),
    )
    .orderBy(desc(csvUploads.createdAt))
    .limit(1);
  const row = rows[0];
  return row?.sha256 && row.salt && row.secretId
    ? { sha256: row.sha256, salt: row.salt, secretId: row.secretId }
    : null;
}

export async function hasPendingProjectDrop(projectId: string) {
  const rows = await db
    .select({ id: csvUploads.id })
    .from(csvUploads)
    .where(
      and(
        eq(csvUploads.projectId, projectId),
        eq(csvUploads.kind, "drop_project"),
        ne(csvUploads.status, "dropped"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export type NewUploadRow = typeof csvUploads.$inferInsert;

type Database = typeof db;

/**
 * Runs statements in order in one transaction on either driver (a transaction
 * on node-postgres, Neon's transactional batch on neon-http) and returns every
 * result, unlike `atomically`, which returns only the first.
 */
async function inOneTransaction(
  build: (executor: Database) => readonly PromiseLike<unknown>[],
): Promise<readonly unknown[]> {
  if (databaseDriver === "node-postgres") {
    return (db as unknown as NodePgDatabase).transaction(async (transaction) => {
      const results: unknown[] = [];
      for (const statement of build(transaction as unknown as Database)) {
        results.push(await statement);
      }
      return results;
    });
  }
  return db.batch(build(db) as unknown as Parameters<Database["batch"]>[0]);
}

export type UploadInsertLimits = {
  readonly maxTablesPerProject: number;
  readonly maxProjectBytes: number;
  readonly dailyFilesPerOrganization: number;
  readonly dailyBytesPerOrganization: number;
};

/** The advisory-lock key that serialises every upload insert of one organisation or project. */
function uploadLock(scope: "organization" | "project", id: string) {
  return sql`SELECT pg_advisory_xact_lock(hashtext(${`csv-upload:${scope}:${id}`}))`;
}

/**
 * Inserts a request's upload rows, and a new reader's sealed secret, only if
 * the limits still hold with them counted and the project's reader is still
 * the one they name. The checks the caller ran before are advisory; these run
 * under the organisation's and the project's advisory locks, so two requests
 * can't both pass on the same usage, or mint two readers. False (nothing
 * kept) when either no longer holds: read the usage again and retry.
 */
export async function insertUploadsWithinLimits(input: {
  readonly organizationId: string;
  readonly projectId: string;
  readonly rows: readonly (NewUploadRow & { readonly id: string })[];
  readonly limits: UploadInsertLimits;
  readonly reader: {
    readonly sha256: string;
    readonly secretId: string;
    /** Set when this request minted the reader. */
    readonly sealed?: SealedUploadReaderSecret;
  };
}): Promise<boolean> {
  const { organizationId, projectId, rows, limits, reader } = input;
  if (!rows.length) return true;
  const ids = rows.map((row) => row.id);
  const live = sql.join(
    LIVE_LOAD_STATUSES.map((status) => sql`${status}`),
    sql`, `,
  );
  const results = await inOneTransaction((executor) => [
    executor.execute(uploadLock("organization", organizationId)),
    executor.execute(uploadLock("project", projectId)),
    ...(reader.sealed
      ? [
          executor
            .insert(encryptedSecrets)
            .values(reader.sealed.values)
            .onConflictDoUpdate({
              target: encryptedSecrets.id,
              set: reader.sealed.updates,
              // Never re-seal a reader that live rows already provision.
              setWhere: sql`NOT EXISTS (
                SELECT 1 FROM csv_upload r
                 WHERE r.project_id = ${projectId} AND r.kind IN ('load', 'load_into')
                   AND r.status <> 'dropped' AND r.reader_secret_id = ${reader.secretId}
                   AND r.reader_password_sha256 IS NOT NULL)`,
            }),
        ]
      : []),
    executor.insert(csvUploads).values([...rows]),
    // Counted with this request's rows: over a limit, or the reader moved, undoes them.
    executor
      .delete(csvUploads)
      .where(
        and(
          inArray(csvUploads.id, ids),
          sql`(
            (SELECT count(*) FROM csv_upload p
              WHERE p.project_id = ${projectId} AND p.kind = 'load' AND p.mode = 'new'
                AND p.status IN (${live}))
              > ${limits.maxTablesPerProject}
            OR (SELECT coalesce(sum(p.size_bytes), 0) FROM csv_upload p
              WHERE p.project_id = ${projectId} AND p.kind IN ('load', 'load_into')
                AND p.status IN (${live}))
              > ${limits.maxProjectBytes}
            OR (SELECT count(*) FROM csv_upload d
              WHERE d.organization_id = ${organizationId} AND d.kind IN ('load', 'load_into')
                AND d.created_at > now() - interval '24 hours')
              > ${limits.dailyFilesPerOrganization}
            OR (SELECT coalesce(sum(d.size_bytes), 0) FROM csv_upload d
              WHERE d.organization_id = ${organizationId} AND d.kind IN ('load', 'load_into')
                AND d.created_at > now() - interval '24 hours')
              > ${limits.dailyBytesPerOrganization}
            -- Another live row names this reader with another hash: the reader
            -- changed, or was minted, since this request read it.
            OR EXISTS (SELECT 1 FROM csv_upload o
              WHERE o.project_id = ${projectId} AND o.kind IN ('load', 'load_into') AND o.status <> 'dropped'
                AND o.reader_secret_id = ${reader.secretId}
                AND o.reader_password_sha256 IS NOT NULL
                AND o.reader_password_sha256 <> ${reader.sha256})
          )`,
        ),
      )
      .returning({ id: csvUploads.id }),
  ]);
  const undone = results.at(-1) as readonly unknown[];
  return undone.length === 0;
}

const VIEW_COLUMNS = {
  id: csvUploads.id,
  mode: csvUploads.mode,
  targetUploadId: csvUploads.targetUploadId,
  status: csvUploads.status,
  filename: csvUploads.filename,
  format: csvUploads.format,
  sizeBytes: csvUploads.sizeBytes,
  asText: csvUploads.asText,
  // The table the file's rows are in. An append or replace holds no name of
  // its own (see `csv_upload_mode_check`): it is its target's. Written out,
  // since drizzle drops the table from column names in a one-table select and
  // the inner query would then read its own row's.
  tableName: sql<string | null>`COALESCE("csv_upload"."table_name", (
    SELECT target.table_name FROM csv_upload target
     WHERE target.id = "csv_upload"."target_upload_id"
       AND target.project_id = "csv_upload"."project_id"))`,
  columns: csvUploads.columns,
  rowCount: csvUploads.rowCount,
  errorCode: csvUploads.errorCode,
  errorMessage: csvUploads.errorMessage,
  objectKey: csvUploads.objectKey,
  createdAt: csvUploads.createdAt,
  loadedAt: csvUploads.loadedAt,
  connectionSyncedAt: csvUploads.connectionSyncedAt,
};

export type UploadRow = {
  readonly id: string;
  readonly mode: CsvUploadMode;
  readonly targetUploadId: string | null;
  readonly status: CsvUploadStatus;
  readonly filename: string | null;
  readonly format: "CSV" | "TSV" | null;
  readonly sizeBytes: number | null;
  readonly asText: boolean;
  readonly tableName: string | null;
  readonly columns: (typeof csvUploads.$inferSelect)["columns"];
  readonly rowCount: number | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly objectKey: string | null;
  readonly createdAt: Date;
  readonly loadedAt: Date | null;
  readonly connectionSyncedAt: Date | null;
};

/** The project's files, newest first; dropped ones are gone from view. */
export async function listProjectUploads(projectId: string): Promise<UploadRow[]> {
  return db
    .select(VIEW_COLUMNS)
    .from(csvUploads)
    .where(and(eq(csvUploads.projectId, projectId), isFile(), ne(csvUploads.status, "dropped")))
    .orderBy(desc(csvUploads.createdAt));
}

/** One file, only within its project: another project's ID matches nothing. */
export async function getProjectUpload(projectId: string, id: string): Promise<UploadRow | null> {
  const rows = await db
    .select(VIEW_COLUMNS)
    .from(csvUploads)
    .where(and(eq(csvUploads.id, id), eq(csvUploads.projectId, projectId), isFile()))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Appends and replaces still on their way into a table: queued or loading, or
 * started in the last few minutes and not yet uploaded. The uploader sends one
 * file per request, so a request can't see by itself that another file is
 * already going into the same table.
 */
export async function pendingIntoTarget(projectId: string, targetUploadId: string) {
  const rows = await db
    .select({ mode: csvUploads.mode, files: sql<number>`count(*)::int` })
    .from(csvUploads)
    .where(
      and(
        eq(csvUploads.projectId, projectId),
        eq(csvUploads.targetUploadId, targetUploadId),
        sql`(${csvUploads.status} IN ('queued', 'loading')
             OR (${csvUploads.status} = 'awaiting_upload'
                 AND ${csvUploads.createdAt} > now() - interval '10 minutes'))`,
      ),
    )
    .groupBy(csvUploads.mode);
  const of = (mode: string) => rows.find((row) => row.mode === mode)?.files ?? 0;
  return { append: of("append"), replace: of("replace") };
}

/**
 * A table a file may append to or replace: a loaded `new` upload of this
 * project, with its table name. Null for anything else.
 */
export async function getUploadTarget(projectId: string, id: string) {
  const rows = await db
    .select({ id: csvUploads.id, tableName: csvUploads.tableName })
    .from(csvUploads)
    .where(
      and(
        eq(csvUploads.id, id),
        eq(csvUploads.projectId, projectId),
        eq(csvUploads.kind, "load"),
        eq(csvUploads.mode, "new"),
        eq(csvUploads.status, "loaded"),
        isNotNull(csvUploads.tableName),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row?.tableName ? { id: row.id, tableName: row.tableName } : null;
}

/** Moves a row from one status to another only if it is still in `from`; true if it moved. */
export async function transitionUpload(
  projectId: string,
  id: string,
  from: readonly CsvUploadStatus[],
  set: Partial<typeof csvUploads.$inferInsert> & { status: CsvUploadStatus },
) {
  const rows = await db
    .update(csvUploads)
    .set({ ...set, updatedAt: new Date() })
    .where(
      and(
        eq(csvUploads.id, id),
        eq(csvUploads.projectId, projectId),
        isFile(),
        inArray(csvUploads.status, [...from]),
      ),
    )
    .returning({ id: csvUploads.id });
  return rows.length > 0;
}

/** Loaded files whose connection hasn't been saved or rescanned yet. */
export async function unsyncedLoadedUploads(projectId: string) {
  return db
    .select({
      id: csvUploads.id,
      storeId: csvUploads.storeId,
      readerSecretId: csvUploads.readerSecretId,
    })
    .from(csvUploads)
    .where(
      and(
        eq(csvUploads.projectId, projectId),
        isFile(),
        eq(csvUploads.status, "loaded"),
        isNull(csvUploads.connectionSyncedAt),
      ),
    );
}

export async function markUploadsSynced(ids: readonly string[]) {
  if (!ids.length) return;
  await db
    .update(csvUploads)
    .set({ connectionSyncedAt: new Date() })
    .where(inArray(csvUploads.id, [...ids]));
}

export async function uploadStoreHost(storeId: string) {
  const rows = await db
    .select({ host: uploadStores.host })
    .from(uploadStores)
    .where(eq(uploadStores.id, storeId))
    .limit(1);
  return rows[0]?.host ?? null;
}

/**
 * Queues dropping a project's database and reader. Called before the
 * project (or its organisation) is deleted; the row outlives both. A no-op for
 * a project that never uploaded.
 */
export async function enqueueProjectDrop(organizationId: string, projectId: string) {
  const stores = await db
    .selectDistinct({ storeId: csvUploads.storeId })
    .from(csvUploads)
    .where(and(eq(csvUploads.projectId, projectId), isFile(), ne(csvUploads.status, "dropped")));
  if (!stores.length) return 0;
  await db.insert(csvUploads).values(
    stores.map(({ storeId }) => ({
      organizationId,
      projectId,
      storeId,
      kind: "drop_project" as const,
      status: "dropping" as const,
    })),
  );
  void wakeIngest();
  return stores.length;
}
