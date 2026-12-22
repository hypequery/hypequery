/**
 * A self-hosted instance's scheduler (decision 0034): the jobs our hosted
 * deployment runs from its platform's cron run here, inside the web service.
 *
 * Each tick, a replica tries to take the lease of every job that is due. The
 * lease is one row in `scheduled_job`, so a job runs once however many
 * replicas are up, and a replica that dies mid-run frees it when the lease
 * expires.
 */

export interface ScheduledJob {
  readonly name: string;
  readonly everyMs: number;
  run(): Promise<unknown>;
}

export interface JobLeaseStore {
  /** Takes the job's lease if it is due and free. A job never seen is due. */
  claim(name: string, now: Date, leasedUntil: Date): Promise<boolean>;
  /** Releases the lease and says when the job is next due. */
  finish(name: string, at: Date, nextRunAt: Date, error: string | null): Promise<void>;
}

export const JOB_LEASE_MS = 30 * 60 * 1_000;
/** A failed job is tried again sooner than its period. */
export const JOB_RETRY_MS = 60 * 60 * 1_000;
export const SCHEDULER_TICK_MS = 60 * 1_000;

export interface SchedulerOptions {
  readonly now?: () => Date;
  readonly log?: (line: string) => void;
}

/** One tick: runs every job this replica could claim, one after another. */
export async function runDueJobs(
  jobs: readonly ScheduledJob[],
  store: JobLeaseStore,
  options: SchedulerOptions = {},
): Promise<string[]> {
  const now = options.now ?? (() => new Date());
  const ran: string[] = [];
  for (const job of jobs) {
    const startedAt = now();
    let claimed: boolean;
    try {
      claimed = await store.claim(
        job.name,
        startedAt,
        new Date(startedAt.getTime() + JOB_LEASE_MS),
      );
    } catch {
      // The database is away: every job waits for the next tick.
      return ran;
    }
    if (!claimed) continue;
    ran.push(job.name);
    let error: string | null = null;
    try {
      await job.run();
    } catch (cause) {
      error = cause instanceof Error ? cause.name : "Error";
      options.log?.(`Scheduled job ${job.name} failed (${error}); it runs again within the hour.`);
    }
    const finishedAt = now();
    const wait = error ? Math.min(job.everyMs, JOB_RETRY_MS) : job.everyMs;
    await store
      .finish(job.name, finishedAt, new Date(finishedAt.getTime() + wait), error)
      .catch(() => undefined);
  }
  return ran;
}

/** Ticks until the process ends. Never keeps the process alive on its own. */
export function startScheduler(
  jobs: readonly ScheduledJob[],
  store: JobLeaseStore,
  options: SchedulerOptions & { readonly tickMs?: number } = {},
): () => void {
  let running = false;
  const tick = async () => {
    // A long job must not overlap its own replica's next tick.
    if (running) return;
    running = true;
    try {
      await runDueJobs(jobs, store, options);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), options.tickMs ?? SCHEDULER_TICK_MS);
  timer.unref?.();
  void tick();
  return () => clearInterval(timer);
}
