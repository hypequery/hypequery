import { clickHouseSettingsForReadonlyLevel, DEFAULT_QUERY_LIMITS } from "./query-limits";
import type { ClickHouseTarget } from "./connection-input";
import type { ClickHouseQuery } from "./clickhouse-query";
import { CHECK_BLOCK_ROWS } from "./measure-check-types";
import {
  ACCESS_PROFILE_QUERY,
  checkQueryBounds,
  parseAccessProfile,
  type CheckQueryBounds,
} from "./access-profile";
import type { DiscoveredSchema } from "./introspection";
import {
  GRAIN_CHECK_LIMITS,
  GrainCheckRefused,
  runGrainChecks,
  withGrainFindings,
} from "./grain-checks";

/** Customer-owned data is queried only by server code, under physical-read and wall-clock caps. */
export async function verifyGrainChecks<C extends ClickHouseTarget>(
  credentials: C,
  queryClickHouse: ClickHouseQuery<C>,
  schema: DiscoveredSchema,
  selectedTables: readonly string[],
) {
  const deadlineMs = Date.now() + GRAIN_CHECK_LIMITS.deadlineMs;
  let settings: ReturnType<typeof clickHouseSettingsForReadonlyLevel> | undefined;
  let bounds: CheckQueryBounds | undefined;
  try {
    const body = await queryClickHouse(credentials, ACCESS_PROFILE_QUERY, {
      maxBytes: 8192,
      timeoutMs: GRAIN_CHECK_LIMITS.timeoutMs,
      deadlineMs: Math.min(deadlineMs, Date.now() + GRAIN_CHECK_LIMITS.timeoutMs),
    });
    const profile = parseAccessProfile(body);
    if (profile) {
      bounds = checkQueryBounds(profile, credentials);
      settings = clickHouseSettingsForReadonlyLevel(profile.readonly, DEFAULT_QUERY_LIMITS);
    }
  } catch {
    /* An unreadable profile leaves all data checks skipped, never uncapped. */
  }

  const results = await runGrainChecks(schema, selectedTables, (sql, timeoutMs) => {
    if (!bounds) throw new GrainCheckRefused("Couldn't read this connection's settings profile.");
    if (bounds.kind === "unbounded") throw new GrainCheckRefused(bounds.reason);
    return queryClickHouse(credentials, sql, {
      maxBytes: GRAIN_CHECK_LIMITS.maxBytes,
      timeoutMs,
      deadlineMs: Math.min(deadlineMs, Date.now() + timeoutMs),
      // readonly 1 refuses any per-query setting: the profile's own limits apply.
      ...(bounds.kind === "own"
        ? {
            settings: {
              ...settings,
              max_execution_time: timeoutMs / 1000,
              max_rows_to_read: GRAIN_CHECK_LIMITS.maxRowsRead,
              max_bytes_to_read: GRAIN_CHECK_LIMITS.maxBytesRead,
              read_overflow_mode: "throw",
              max_block_size: CHECK_BLOCK_ROWS,
            },
          }
        : {}),
    });
  });
  return withGrainFindings(schema, results);
}
