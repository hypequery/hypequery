import { ClickHouseError, type StoreAdmin } from "./clickhouse-admin.js";
import { dropProject, dropUpload } from "./drop.js";
import {
  leaseNextJob,
  nextJobDueInMs,
  markFailed,
  markLoaded,
  releaseLease,
  renewLease,
  retryLater,
  unlockTargetTable,
  type IngestSql,
  type UploadJob,
} from "./jobs.js";
import { loadUpload, swapCommittedOrCleared } from "./load.js";
import type { UploadObjects } from "./s3.js";
import type { UploadSource } from "@hypequery/onboard-engine/csv-mapping";
import type { OperationalLogLevel } from "../operational-logs.js";

/**
 * The ingest worker's loop. Each slot leases one job at a time, runs
 * it, and records the outcome. Transient failures go back to the queue with
 * exponential backoff until `maxAttempts`; a drop keeps retrying, since
 * nothing else would remove the data.
 */

export type IngestLog = (
  level: OperationalLogLevel,
  message: string,
  event: { readonly event: string } & Record<string, unknown>,
) => void;

export interface WorkerDependencies {
  readonly sql: IngestSql;
  /** The admin connection for a store; throws for a store with no credential. */
  readonly admin: (storeId: string) => StoreAdmin;
  readonly objects: UploadObjects;
  readonly source: (objectKey: string) => UploadSource | Promise<UploadSource>;
  readonly owner: string;
  readonly leaseMs: number;
  readonly maxAttempts: number;
  readonly log: IngestLog;
  /** Backoff before attempt `attempts + 1`; defaults to `backoffMs`. */
  readonly backoff?: (attempts: number) => number;
}

const BACKOFF_BASE_MS = 15_000;
const BACKOFF_MAX_MS = 15 * 60_000;
/** A load cancelled by its project's pending drop waits this long before it's leased again. */
export const CANCELLED_RETRY_MS = 5_000;

/** 15 s, 30 s, 1 min, … up to 15 min, with ±20% jitter. */
export function backoffMs(attempts: number, random = Math.random) {
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));
  return Math.round(base * (0.8 + 0.4 * random()));
}

/** Only names and codes: an error's message can quote SQL or a URL. */
function errorFields(error: unknown) {
  return {
    errorName: error instanceof Error ? error.name : "unknown",
    clickhouseCode: error instanceof ClickHouseError ? error.code : null,
    httpStatus: error instanceof ClickHouseError ? error.httpStatus : null,
  };
}

export type JobResult = "loaded" | "failed" | "retry" | "dropped" | "cancelled" | "busy" | "lost";

/** Runs one leased job to its next state. Never throws for the job's own failure. */
export async function processJob(deps: WorkerDependencies, job: UploadJob): Promise<JobResult> {
  const { sql, owner } = deps;
  const fields = {
    uploadId: job.id,
    projectId: job.projectId,
    storeId: job.storeId,
    kind: job.kind,
  };
  const started = Date.now();
  const renewal = setInterval(
    () => {
      renewLease(sql, job, owner, deps.leaseMs).catch(() => undefined);
    },
    Math.max(1_000, Math.floor(deps.leaseMs / 3)),
  );
  renewal.unref();
  try {
    const admin = deps.admin(job.storeId);
    if (job.status === "dropping") {
      const run = job.kind === "drop_project" ? dropProject : dropUpload;
      const outcome = await run({ sql, admin, objects: deps.objects, owner }, job);
      if (outcome.kind === "wait") {
        await retryLater(sql, job, owner, 5_000);
        return "retry";
      }
      deps.log("info", "Upload dropped.", {
        event: "ingest_job_dropped",
        ...fields,
        durationMs: Date.now() - started,
      });
      return "dropped";
    }

    // An append or replace whose swap went through on an earlier attempt is
    // loaded, whatever failed after it: it runs once more to finish its cleanup.
    let swapped = false;
    if (job.attempts > deps.maxAttempts) {
      try {
        swapped = await swapCommittedOrCleared({ sql, admin }, job);
      } catch (error) {
        // The store can't say: keep trying for as many attempts again before
        // giving up on a job whose rows may be in the table.
        if (job.attempts <= deps.maxAttempts * 2) throw error;
      }
    }
    if (job.attempts > deps.maxAttempts && !swapped) {
      // Unlocked only by the worker that recorded the failure: if the lease
      // was lost, another worker is running this job and still needs the lock.
      const failed = await markFailed(sql, job, owner, {
        code: "load-failed",
        message: "We couldn't load this file. Try again later, or delete it and upload it again.",
      });
      if (failed) await unlockTargetTable(sql, job);
      deps.log("error", "Upload load gave up after repeated failures.", {
        event: "ingest_job_failed",
        ...fields,
        failureCode: "load-failed",
        attempts: job.attempts,
      });
      return "failed";
    }

    const outcome = await loadUpload(
      { sql, admin, objects: deps.objects, source: deps.source, owner },
      job,
    );
    if (outcome.kind === "cancelled") {
      // Back in the queue for later, not released: a released `loading` row is
      // leased again at once, ahead of the project drop it is waiting for.
      await retryLater(sql, job, owner, CANCELLED_RETRY_MS);
      return "cancelled";
    }
    if (outcome.kind === "busy") {
      // Another append or replace is rewriting the table: wait for it. A wait
      // isn't an attempt, or the third file appended to one table would fail.
      await retryLater(sql, job, owner, CANCELLED_RETRY_MS, { waiting: true });
      return "busy";
    }
    if (outcome.kind === "failed") {
      // Failed is final: the table is free for the next append or replace.
      if (await markFailed(sql, job, owner, outcome)) await unlockTargetTable(sql, job);
      deps.log("warn", "Upload load failed.", {
        event: "ingest_job_failed",
        ...fields,
        failureCode: outcome.code,
        asText: job.asText,
        durationMs: Date.now() - started,
      });
      return "failed";
    }
    if (!(await markLoaded(sql, job, owner, outcome))) {
      // Deleted or taken over meanwhile; its next state is picked up next.
      await releaseLease(sql, job, owner);
      return "lost";
    }
    deps.log("info", "Upload loaded.", {
      event: "ingest_job_loaded",
      ...fields,
      rowCount: outcome.rowCount,
      asText: job.asText,
      durationMs: Date.now() - started,
    });
    return "loaded";
  } catch (error) {
    const delay = (deps.backoff ?? backoffMs)(job.attempts);
    deps.log(job.kind === "drop_project" ? "error" : "warn", "Upload job will retry.", {
      event: "ingest_job_retry",
      ...fields,
      attempts: job.attempts,
      retryInMs: delay,
      ...errorFields(error),
    });
    await retryLater(sql, job, owner, delay).catch(() => undefined);
    return "retry";
  } finally {
    clearInterval(renewal);
  }
}

export interface IngestWorkerOptions {
  readonly concurrency: number;
  readonly pollIntervalMs: number;
  readonly heartbeatIntervalMs: number;
  readonly capacityIntervalMs: number;
  /** The capacity check, run every `capacityIntervalMs`. */
  readonly capacityCheck?: () => Promise<unknown>;
  /**
   * Stop once no job has run for this long (a Cloud Run job, which the web
   * tier starts when work is queued). Null or absent: run until stopped.
   * In this mode the capacity check runs once, at the end, and only if the
   * run did some work, so a scheduled start never wakes an idling store.
   */
  readonly exitWhenIdleMs?: number | null;
  /** With `exitWhenIdleMs`: keep running for a job due within this long (default 5 min). */
  readonly waitForDueWithinMs?: number;
  /** Stop leasing after this long and drain (a Cloud Run job's task timeout). */
  readonly maxRuntimeMs?: number | null;
}

export interface IngestWorker {
  /** Stops leasing and resolves when running jobs finish. */
  stop(): Promise<void>;
  readonly done: Promise<void>;
  readonly counts: Readonly<Record<JobResult, number>>;
  /** The last lease query failed (for a job run's exit code). */
  readonly lastLeaseFailed: boolean;
}

export function startIngestLoop(
  deps: WorkerDependencies,
  options: IngestWorkerOptions,
): IngestWorker {
  let stopping = false;
  const sleepers = new Set<() => void>();
  const counts: Record<JobResult, number> = {
    loaded: 0,
    failed: 0,
    retry: 0,
    dropped: 0,
    cancelled: 0,
    busy: 0,
    lost: 0,
  };
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        sleepers.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, ms);
      sleepers.add(wake);
    });

  const startedAt = Date.now();
  const jobMode = options.exitWhenIdleMs != null;
  // Idle exit: no slot has a job, none has had one for `exitWhenIdleMs`, and
  // no job comes due soon. Only a lease that succeeded and found nothing
  // counts, so a database outage isn't mistaken for an empty queue.
  let running = 0;
  let lastBusy = Date.now();
  let worked = false;
  let lastLeaseFailed = false;
  const halt = () => {
    stopping = true;
    for (const wake of [...sleepers]) wake();
  };
  const pastMaxRuntime = () =>
    options.maxRuntimeMs != null && Date.now() - startedAt >= options.maxRuntimeMs;
  async function shouldExit() {
    if (pastMaxRuntime()) return true;
    if (!jobMode || running > 0 || Date.now() - lastBusy < options.exitWhenIdleMs!) return false;
    try {
      const due = await nextJobDueInMs(deps.sql);
      return due === null || due > (options.waitForDueWithinMs ?? 300_000);
    } catch {
      return false;
    }
  }

  async function slot() {
    while (!stopping) {
      let job: UploadJob | null = null;
      let leased = false;
      try {
        job = await leaseNextJob(deps.sql, deps.owner, deps.leaseMs);
        leased = true;
      } catch (error) {
        deps.log("error", "Ingest worker couldn't lease a job.", {
          event: "ingest_lease_failed",
          ...errorFields(error),
        });
      }
      lastLeaseFailed = !leased;
      if (!job) {
        if (leased ? await shouldExit() : pastMaxRuntime()) {
          halt();
          break;
        }
        await sleep(options.pollIntervalMs);
        continue;
      }
      running += 1;
      worked = true;
      try {
        counts[await processJob(deps, job)] += 1;
      } finally {
        running -= 1;
        lastBusy = Date.now();
      }
      if (pastMaxRuntime()) halt();
    }
  }

  const timers: NodeJS.Timeout[] = [];
  timers.push(
    setInterval(() => {
      deps.log("info", "Ingest worker heartbeat.", { event: "ingest_worker_heartbeat", ...counts });
    }, options.heartbeatIntervalMs),
  );
  const runCheck = () =>
    options.capacityCheck!().catch((error: unknown) =>
      deps.log("error", "Upload store capacity check failed.", {
        event: "upload_store.capacity_check_failed",
        ...errorFields(error),
      }),
    );
  if (options.capacityCheck && !jobMode) {
    void runCheck();
    timers.push(setInterval(runCheck, options.capacityIntervalMs));
  }

  const done = Promise.all(Array.from({ length: options.concurrency }, slot))
    .then(async () => {
      // A job run checks once, after its work: loads and drops are what move
      // the counts, and a run that did nothing leaves the store asleep.
      if (options.capacityCheck && jobMode && worked) await runCheck();
    })
    .then(() => {
      for (const timer of timers) clearInterval(timer);
    });

  return {
    counts,
    done,
    get lastLeaseFailed() {
      return lastLeaseFailed;
    },
    async stop() {
      halt();
      await done;
    },
  };
}
