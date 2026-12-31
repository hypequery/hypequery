import { sql, type SQL } from "drizzle-orm";

import { retentionDaysSql } from "../../../scripts/retention-periods.mjs";
import { RETENTION_PERIODS, type RetentionKey } from "./periods";

/**
 * The time before which a project's rows are past its organisation's period,
 * as SQL to compare a timestamp with. The same rule the clean-up jobs delete
 * by, so a row past its period is hidden even before a job has removed it.
 */
export function retentionCutoff(projectId: string, key: RetentionKey, now: Date): SQL {
  const period = RETENTION_PERIODS[key];
  return sql`(${now.toISOString()}::timestamptz - make_interval(hours => 24 * COALESCE((
    SELECT ${sql.raw(retentionDaysSql(period))}
    FROM organization_retention AS retention
    JOIN project AS owner ON owner.organization_id = retention.organization_id
    WHERE owner.id = ${projectId}
  ), ${sql.raw(String(period.defaultDays))})))`;
}
