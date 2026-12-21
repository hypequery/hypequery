import { Pool } from "pg";
import { survivePoolErrors } from "../database-pool.js";
import { writeOperationalLog } from "../operational-logs.js";
import { runCapacityCheck } from "./capacity.js";
import { createStoreAdmin, type StoreAdmin } from "./clickhouse-admin.js";
import { ingestConfiguration } from "./configuration.js";
import type { IngestSql } from "./jobs.js";
import { uploadStorage } from "./storage.js";
import { startIngestLoop } from "./worker.js";

/**
 * `HYPEQUERY_EXECUTOR_ROLE=ingest`. The upload store's only writer
 * (decision 0023 §4); it serves no HTTP. SIGTERM stops leasing and waits up
 * to `INGEST_SHUTDOWN_GRACE_MS` for running jobs; one cut off is re-leased
 * when its lease expires. With `INGEST_EXIT_WHEN_IDLE_MS` (a Cloud Run job)
 * it exits once no job has run for that long.
 */
export async function startIngestWorker(environment: NodeJS.ProcessEnv) {
  const configuration = ingestConfiguration(environment);
  const pool = new Pool({
    connectionString: configuration.databaseUrl,
    application_name: "hypequery-ingest",
    max: configuration.concurrency + 2,
    connectionTimeoutMillis: 10_000,
    query_timeout: 30_000,
  });
  survivePoolErrors(pool);
  const sql: IngestSql = {
    async query<T>(text: string, values: readonly unknown[] = []) {
      const result = await pool.query(text, [...values]);
      return { rows: result.rows as T[], rowCount: result.rowCount };
    },
  };

  const { objects, source, adminSettings } = uploadStorage(configuration.storage);
  const admins = new Map<string, StoreAdmin>();
  const admin = (storeId: string) => {
    let client = admins.get(storeId);
    if (!client) {
      const credential = configuration.stores.get(storeId);
      if (!credential) throw new Error("No admin credential for this upload store.");
      client = createStoreAdmin(credential, { settings: adminSettings });
      admins.set(storeId, client);
    }
    return client;
  };

  const worker = startIngestLoop(
    {
      sql,
      admin,
      objects,
      source,
      owner: configuration.workerId,
      leaseMs: configuration.leaseMs,
      maxAttempts: configuration.maxAttempts,
      log: writeOperationalLog,
    },
    {
      concurrency: configuration.concurrency,
      pollIntervalMs: configuration.pollIntervalMs,
      heartbeatIntervalMs: configuration.heartbeatIntervalMs,
      capacityIntervalMs: configuration.capacityIntervalMs,
      exitWhenIdleMs: configuration.exitWhenIdleMs,
      maxRuntimeMs: configuration.maxRuntimeMs,
      // Only stores this worker holds a credential for are reachable.
      capacityCheck: () =>
        runCapacityCheck({ sql, queryStore: (storeId, query) => admin(storeId).objects(query) }),
    },
  );
  writeOperationalLog("info", "Ingest worker started.", {
    event: "ingest_worker_started",
    workerId: configuration.workerId,
    concurrency: configuration.concurrency,
    storage: configuration.storage.provider,
    exitWhenIdleMs: configuration.exitWhenIdleMs,
    stores: [...configuration.stores.keys()],
  });

  let stopping: Promise<void> | undefined;
  const shutdown = () => {
    stopping ??= (async () => {
      writeOperationalLog("info", "Ingest worker stopping.", { event: "ingest_worker_stopping" });
      const deadline = new Promise<"timeout">((resolve) =>
        setTimeout(() => resolve("timeout"), configuration.shutdownGraceMs).unref(),
      );
      const result = await Promise.race([worker.stop().then(() => "drained" as const), deadline]);
      writeOperationalLog(result === "drained" ? "info" : "warn", "Ingest worker stopped.", {
        event: "ingest_worker_stopped",
        forced: result !== "drained",
        ...worker.counts,
      });
      await pool.end().catch(() => undefined);
      process.exit(0);
    })();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  await worker.done;
  // Only an idle or max-runtime exit gets here (a Cloud Run job); a signal
  // exits in `shutdown`. A run whose last lease failed exits non-zero, so a
  // database outage shows as a failed execution, not a quiet one.
  if (!stopping) {
    const failed = worker.lastLeaseFailed;
    writeOperationalLog(failed ? "error" : "info", "Ingest worker exiting.", {
      event: "ingest_worker_idle_exit",
      leaseFailing: failed,
      ...worker.counts,
    });
    await pool.end().catch(() => undefined);
    process.exit(failed ? 1 : 0);
  }
}
