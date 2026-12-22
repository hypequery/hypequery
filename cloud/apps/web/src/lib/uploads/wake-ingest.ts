import {
  metadataServerAccessToken,
  type AccessTokenSource,
} from "@hypequery-app/execution-contract/gcp-kms";

/**
 * On Google Cloud the ingest worker is a Cloud Run job that drains the queue
 * and exits (`INGEST_EXIT_WHEN_IDLE_MS`), so it costs nothing while no file
 * is loading. This starts an execution once work is queued. A Cloud Scheduler
 * trigger every few minutes is the backstop for a start that fails or a retry
 * that comes due later, so this never throws and never blocks the request.
 *
 * `UPLOAD_INGEST_JOB` is the job's resource name; unset (AWS, local
 * development) this does nothing, as an always-on worker is polling.
 */
const JOB =
  /^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/locations\/[a-z0-9-]+\/jobs\/[a-z][a-z0-9-]{0,62}$/;
/** A running execution keeps polling until idle, so a second start this soon is waste. */
const DEBOUNCE_MS = 20_000;
const REQUEST_TIMEOUT_MS = 10_000;

type Environment = Readonly<Record<string, string | undefined>>;

export interface WakeIngestDeps {
  readonly fetch?: typeof fetch;
  readonly accessToken?: AccessTokenSource;
  readonly now?: () => number;
  readonly log?: (message: string, fields: Record<string, unknown>) => void;
}

export function ingestJobName(environment: Environment = process.env): string | null {
  const name = environment.UPLOAD_INGEST_JOB?.trim();
  if (!name) return null;
  if (!JOB.test(name)) {
    throw new Error("UPLOAD_INGEST_JOB must be projects/…/locations/…/jobs/….");
  }
  return name;
}

export function createIngestWaker(
  environment: Environment = process.env,
  deps: WakeIngestDeps = {},
) {
  const fetchImpl = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;
  const log =
    deps.log ?? ((message, fields) => console.error(JSON.stringify({ message, ...fields })));
  let accessToken = deps.accessToken;
  let lastStart = Number.NEGATIVE_INFINITY;

  return async function wakeIngest(): Promise<void> {
    let job: string | null;
    try {
      job = ingestJobName(environment);
    } catch (error) {
      log("Ingest job not started.", {
        event: "ingest_job_start_failed",
        error: (error as Error).message,
      });
      return;
    }
    if (!job || now() - lastStart < DEBOUNCE_MS) return;
    lastStart = now();
    try {
      accessToken ??= metadataServerAccessToken();
      const response = await fetchImpl(`https://run.googleapis.com/v2/${job}:run`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await accessToken()}`,
          "Content-Type": "application/json",
        },
        body: "{}",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error(`Cloud Run refused (HTTP ${response.status}).`);
    } catch (error) {
      // The next queued file tries again; the scheduled run picks this one up.
      lastStart = Number.NEGATIVE_INFINITY;
      log("Ingest job not started.", {
        event: "ingest_job_start_failed",
        error: error instanceof Error ? error.message : "unknown",
      });
    }
  };
}

/** The process's waker: queued uploads and drops call this. */
export const wakeIngest = createIngestWaker();
