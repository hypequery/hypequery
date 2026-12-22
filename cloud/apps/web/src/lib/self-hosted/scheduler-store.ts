import { sql } from "drizzle-orm";

import { db } from "@/db";

import type { JobLeaseStore } from "./scheduler";

/** The lease in `scheduled_job`: claimed and released in one statement each. */
export const jobLeaseStore: JobLeaseStore = {
  async claim(name, now, leasedUntil) {
    const result = await db.execute(sql`
      INSERT INTO scheduled_job (name, next_run_at, leased_until, last_started_at)
      VALUES (${name}, ${now}, ${leasedUntil}, ${now})
      ON CONFLICT (name) DO UPDATE
        SET leased_until = EXCLUDED.leased_until, last_started_at = EXCLUDED.last_started_at
        WHERE scheduled_job.next_run_at <= ${now}
          AND (scheduled_job.leased_until IS NULL OR scheduled_job.leased_until < ${now})
      RETURNING name
    `);
    return result.rows.length > 0;
  },

  async finish(name, at, nextRunAt, error) {
    await db.execute(sql`
      UPDATE scheduled_job
      SET next_run_at = ${nextRunAt}, leased_until = NULL, last_finished_at = ${at}, last_error = ${error}
      WHERE name = ${name}
    `);
  },
};
