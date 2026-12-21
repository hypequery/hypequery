import { SAFE_IDENTIFIER } from "@hypequery/onboard-engine/introspection";
import { uploadDatabaseName } from "@hypequery/onboard-engine/upload-store";
import type { StoreAdmin } from "./clickhouse-admin.js";
import { stagingTableName } from "./load.js";
import {
  dependentObjectKeys,
  liveProjectLoads,
  markDropped,
  markProjectDropped,
  projectObjectKeys,
  tableLockedByOther,
  unlockTargetTable,
  type IngestSql,
  type UploadJob,
} from "./jobs.js";
import type { UploadObjects } from "./s3.js";

/**
 * Decision 0023 §6: deleting one uploaded table, or everything a
 * project uploaded. Both are idempotent, and neither needs the project or
 * organisation row: `csv_upload` outlives them.
 */

export interface DropDependencies {
  readonly sql: IngestSql;
  readonly admin: StoreAdmin;
  readonly objects: UploadObjects;
  readonly owner: string;
}

export type DropOutcome = { readonly kind: "dropped" } | { readonly kind: "wait" };

function quoteIdentifier(name: string) {
  if (!SAFE_IDENTIFIER.test(name)) throw new Error("Unsafe identifier.");
  return `\`${name}\``;
}

/**
 * A `load` row the user deleted. A `new` row: its table, its object and those
 * of the appends and replaces still queued for the table, once no append or
 * replace is rewriting it. An append or replace row: only its object and any
 * staging table it left; the rows it already added stay in the table.
 */
export async function dropUpload(deps: DropDependencies, job: UploadJob): Promise<DropOutcome> {
  const database = uploadDatabaseName(job.projectId);
  if (job.mode !== "new") {
    await deps.admin.command(
      `DROP TABLE IF EXISTS ${quoteIdentifier(database)}.${quoteIdentifier(stagingTableName(job.id))} SYNC`,
    );
    if (job.objectKey) await deps.objects.delete(job.objectKey);
    await markDropped(deps.sql, job, deps.owner);
    await unlockTargetTable(deps.sql, job);
    return { kind: "dropped" };
  }
  if (await tableLockedByOther(deps.sql, job)) return { kind: "wait" };
  for (const key of await dependentObjectKeys(deps.sql, job)) await deps.objects.delete(key);
  if (job.tableName) {
    await deps.admin.command(
      `DROP TABLE IF EXISTS ${quoteIdentifier(database)}.${quoteIdentifier(job.tableName)} SYNC`,
    );
  }
  if (job.objectKey) await deps.objects.delete(job.objectKey);
  await markDropped(deps.sql, job, deps.owner);
  return { kind: "dropped" };
}

/**
 * A deleted project: its objects, database and reader. Waits while another
 * worker is mid-load on the project, so that load can't recreate the
 * database after the drop; loads that start later see the drop and stop.
 */
export async function dropProject(deps: DropDependencies, job: UploadJob): Promise<DropOutcome> {
  if ((await liveProjectLoads(deps.sql, job)) > 0) return { kind: "wait" };
  const database = quoteIdentifier(uploadDatabaseName(job.projectId));
  for (const key of await projectObjectKeys(deps.sql, job.projectId)) {
    await deps.objects.delete(key);
  }
  await deps.admin.command(`DROP DATABASE IF EXISTS ${database} SYNC`);
  await deps.admin.command(`DROP USER IF EXISTS ${database}`);
  await markProjectDropped(deps.sql, job, deps.owner);
  return { kind: "dropped" };
}
