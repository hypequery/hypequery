/**
 * What a self-hosted instance's scheduler runs (decision 0034 §10, §11). Our
 * hosted deployment runs the same work from its platform's cron and from
 * `apps/web/scripts`, with a database role per job; here the app's own
 * database user does it.
 */

import pg from "pg";

import { clusterAgentFeedback } from "@/lib/agent-feedback/jobs";

import { enforceEmbedThreadRetention } from "../../../scripts/cleanup-embed-threads.mjs";
import { enforceRequestLogRetention } from "../../../scripts/cleanup-request-logs.mjs";
import { enforceRetention } from "../../../scripts/cleanup-retention.mjs";
import type { ScheduledJob } from "./scheduler";
import { sendTelemetry, telemetrySettings, TELEMETRY_INTERVAL_MS } from "./telemetry";
import { instanceSettings, telemetryStore } from "./telemetry-store";
import { checkForUpdate, updateCheckEnabled, UPDATE_CHECK_INTERVAL_MS } from "./update-check";
import { updateStore } from "./update-store";

type Environment = Readonly<Record<string, string | undefined>>;

const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;

/** The retention scripts delete in batches over one connection of their own. */
async function withRetentionClient<Result>(
  databaseUrl: string,
  job: string,
  run: (client: pg.Pool) => Promise<Result>,
): Promise<Result> {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    application_name: `hypequery-${job}`,
    max: 1,
  });
  try {
    return await run(pool);
  } finally {
    await pool.end();
  }
}

export function selfHostedJobs(environment: Environment, databaseUrl: string): ScheduledJob[] {
  const jobs: ScheduledJob[] = [
    {
      name: "request-log-retention",
      everyMs: HOUR_MS,
      run: () =>
        withRetentionClient(databaseUrl, "request-log-retention", enforceRequestLogRetention),
    },
    {
      name: "data-retention",
      everyMs: DAY_MS,
      run: () => withRetentionClient(databaseUrl, "data-retention", enforceRetention),
    },
    {
      name: "thread-retention",
      everyMs: DAY_MS,
      run: () => withRetentionClient(databaseUrl, "thread-retention", enforceEmbedThreadRetention),
    },
    { name: "agent-feedback-cluster", everyMs: DAY_MS, run: () => clusterAgentFeedback() },
  ];
  if (telemetrySettings(environment).enabled) {
    jobs.push({
      name: "instance-telemetry",
      everyMs: TELEMETRY_INTERVAL_MS,
      run: () =>
        sendTelemetry(environment, { store: telemetryStore, settings: instanceSettings, fetch }),
    });
  }
  if (updateCheckEnabled(environment)) {
    jobs.push({
      name: "update-check",
      everyMs: UPDATE_CHECK_INTERVAL_MS,
      run: () => checkForUpdate(environment, { store: updateStore, fetch }),
    });
  }
  return jobs;
}
