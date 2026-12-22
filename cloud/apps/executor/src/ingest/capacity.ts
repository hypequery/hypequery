/**
 * Decision 0023 §8: capacity of each hosted upload store.
 *
 * Call from the ingest worker's loop, every few minutes (not per job):
 *
 * ```ts
 * import { runCapacityCheck } from "./capacity.js";
 *
 * await runCapacityCheck({
 *   sql: pool,                                   // pg Pool / Client (ingest role)
 *   queryStore: (storeId, sql) => adminQuery(storeId, sql), // rows as JSON objects
 *   log: writeOperationalLog,                    // optional, this is the default
 *   now: () => new Date(),                       // optional
 * });
 * ```
 *
 * For every `upload_store` row that isn't `retired` it counts, on that store,
 * the `up_%` databases, the tables in them and the bytes of their active parts,
 * then writes `database_count`, `table_count`, `bytes_used` and
 * `capacity_checked_at`. A store that can't be reached is skipped and logged
 * (`upload_store.capacity_check_failed`); the others still run. It never throws
 * for one store's failure, only if Postgres itself fails to list stores.
 *
 * Thresholds:
 * - at ≥ 80% of any cap it logs `upload_store.capacity` at `warn`; the ingest
 *   stack's metric filter turns that into a CloudWatch alarm, which is the
 *   signal to run `scripts/upload-store-add.mjs`.
 * - at ≥ 95% (`FULL_RATIO`) it sets `status = 'full'` and logs at `error`.
 *   Not at 100%: a full store still serves its existing projects, which keep
 *   adding tables and bytes up to their own caps, so new projects stop
 *   arriving while there is still room for those already there.
 * - a `full` store that falls back below 80% (after drops) returns to `open`.
 */
import { writeOperationalLog, type OperationalLogLevel } from "../operational-logs.js";

export const ALARM_RATIO = 0.8;
export const FULL_RATIO = 0.95;

export interface CapacitySqlClient {
  query<R = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: R[] }>;
}

/** Runs one read-only statement as the store's admin user; returns rows as objects. */
export type StoreAdminQuery = (
  storeId: string,
  sql: string,
) => Promise<readonly Record<string, unknown>[]>;

export type CapacityLog = (
  level: OperationalLogLevel,
  message: string,
  event: { readonly event: string } & Record<string, unknown>,
) => void;

export interface CapacityCheckDeps {
  readonly sql: CapacitySqlClient;
  readonly queryStore: StoreAdminQuery;
  readonly log?: CapacityLog;
  readonly now?: () => Date;
}

export interface StoreCapacity {
  readonly storeId: string;
  readonly databases: number;
  readonly tables: number;
  readonly bytes: number;
  readonly databaseRatio: number;
  readonly tableRatio: number;
  readonly bytesRatio: number;
  readonly status: "open" | "full";
}

interface StoreRow {
  id: string;
  status: "open" | "full";
  max_databases: number | string;
  max_tables: number | string;
  max_bytes: number | string;
}

// `_` is a LIKE wildcard, so it is escaped: only `up_<hex>` databases count.
export const CAPACITY_QUERY = `SELECT
  (SELECT count() FROM system.databases WHERE name LIKE 'up\\\\_%') AS databases,
  (SELECT count() FROM system.tables WHERE database LIKE 'up\\\\_%') AS tables,
  (SELECT sum(bytes_on_disk) FROM system.parts WHERE active AND database LIKE 'up\\\\_%') AS bytes`;

function toNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function round(ratio: number): number {
  return Math.round(ratio * 1000) / 1000;
}

export async function runCapacityCheck(deps: CapacityCheckDeps): Promise<StoreCapacity[]> {
  const log = deps.log ?? writeOperationalLog;
  const now = deps.now ?? (() => new Date());
  const { rows: stores } = await deps.sql.query<StoreRow>(
    `SELECT id, status, max_databases, max_tables, max_bytes
       FROM upload_store WHERE status <> 'retired' ORDER BY id`,
  );
  const results: StoreCapacity[] = [];
  for (const store of stores) {
    let row: Record<string, unknown> | undefined;
    try {
      [row] = await deps.queryStore(store.id, CAPACITY_QUERY);
    } catch (error) {
      log("error", "Upload store capacity check failed.", {
        event: "upload_store.capacity_check_failed",
        storeId: store.id,
        errorName: error instanceof Error ? error.name : "unknown",
      });
      continue;
    }
    const databases = toNumber(row?.databases);
    const tables = toNumber(row?.tables);
    const bytes = toNumber(row?.bytes);
    const databaseRatio = databases / Math.max(1, toNumber(store.max_databases));
    const tableRatio = tables / Math.max(1, toNumber(store.max_tables));
    const bytesRatio = bytes / Math.max(1, toNumber(store.max_bytes));
    const worst = Math.max(databaseRatio, tableRatio, bytesRatio);
    const status: "open" | "full" =
      worst >= FULL_RATIO ? "full" : worst < ALARM_RATIO ? "open" : store.status;

    await deps.sql.query(
      `UPDATE upload_store
          SET database_count = $2, table_count = $3, bytes_used = $4,
              capacity_checked_at = $5, status = $6
        WHERE id = $1 AND status <> 'retired'`,
      [store.id, databases, tables, bytes, now(), status],
    );

    const level: OperationalLogLevel =
      worst >= FULL_RATIO ? "error" : worst >= ALARM_RATIO ? "warn" : "info";
    log(level, "Upload store capacity.", {
      event: "upload_store.capacity",
      storeId: store.id,
      status,
      previousStatus: store.status,
      databases,
      tables,
      bytes,
      databaseRatio: round(databaseRatio),
      tableRatio: round(tableRatio),
      bytesRatio: round(bytesRatio),
      maxRatio: round(worst),
    });
    results.push({
      storeId: store.id,
      databases,
      tables,
      bytes,
      databaseRatio,
      tableRatio,
      bytesRatio,
      status,
    });
  }
  return results;
}
