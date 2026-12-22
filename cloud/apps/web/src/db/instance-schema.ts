import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * A self-hosted instance's own scheduler (decision 0034): one row per job.
 * A replica claims a due job by taking its lease in one statement, so the
 * job runs once however many replicas are up, and a replica that dies
 * mid-run loses the lease when it expires.
 *
 * Our hosted deployment runs its jobs from its platform's scheduler and
 * never writes here.
 */
export const scheduledJobs = pgTable("scheduled_job", {
  name: text("name").primaryKey(),
  nextRunAt: timestamp("next_run_at", { mode: "date", withTimezone: true }).notNull(),
  /** Set while a replica runs the job. */
  leasedUntil: timestamp("leased_until", { mode: "date", withTimezone: true }),
  lastStartedAt: timestamp("last_started_at", { mode: "date", withTimezone: true }),
  lastFinishedAt: timestamp("last_finished_at", { mode: "date", withTimezone: true }),
  /** The last run's error name, or null when it succeeded. Never a message. */
  lastError: text("last_error"),
});

/**
 * Small facts an instance keeps about itself, by key. `instance_id` is the
 * random identifier its telemetry is sent under.
 */
export const instanceState = pgTable("instance_state", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
});
