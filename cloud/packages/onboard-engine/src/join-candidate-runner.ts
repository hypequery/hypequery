import {
  ACCESS_PROFILE_QUERY,
  checkQueryBounds,
  parseAccessProfile,
  type CheckQueryBounds,
} from "./access-profile";
import type { ClickHouseTarget } from "./connection-input";
import type { DiscoveredSchema } from "./introspection";
import {
  checkJoinCandidates,
  JOIN_CANDIDATE_LIMITS,
  JoinCheckRefused,
  type JoinHint,
} from "./join-candidates";
import type { JoinQuery, JoinReadLimits } from "./join-sql";
import type { ClickHouseQuery } from "./clickhouse-query";
import { CHECK_MEMORY_BYTES, checkMemoryBytes } from "./check-memory";

export type { JoinQuery };

/**
 * Per-probe caps: reads, sets, joins and group-by keys are sized to the
 * probe's planned reads (at most `JOIN_CANDIDATE_LIMITS.maxRowsRead`).
 * Memory is 128 MiB, or 512 MiB for a `FINAL` read (check-memory.ts), and a
 * group by that outgrows its share spills to disk.
 */
export const joinQuerySettings = (
  timeoutMs: number,
  limits: JoinReadLimits = {
    maxRowsRead: JOIN_CANDIDATE_LIMITS.maxRowsRead,
    maxBytesRead: JOIN_CANDIDATE_LIMITS.maxBytesRead,
  },
  memoryBytes: number = CHECK_MEMORY_BYTES,
) => ({
  readonly: 2,
  cancel_http_readonly_queries_on_client_close: 1,
  optimize_move_to_prewhere: 0,
  optimize_move_to_prewhere_if_final: 0,
  do_not_merge_across_partitions_select_final: 0,
  max_execution_time: timeoutMs / 1000,
  timeout_overflow_mode: "throw",
  max_threads: 2,
  max_memory_usage: memoryBytes,
  max_bytes_before_external_group_by: JOIN_CANDIDATE_LIMITS.groupByBytesBeforeSpill,
  max_rows_to_read: limits.maxRowsRead,
  max_bytes_to_read: limits.maxBytesRead,
  read_overflow_mode: "throw",
  max_rows_in_set: limits.maxRowsRead,
  max_bytes_in_set: limits.maxBytesRead,
  set_overflow_mode: "throw",
  max_rows_in_join: limits.maxRowsRead,
  max_bytes_in_join: limits.maxBytesRead,
  join_overflow_mode: "throw",
  join_use_nulls: 1,
  max_rows_to_group_by: limits.maxRowsRead,
  group_by_overflow_mode: "throw",
  max_result_rows: 1,
  result_overflow_mode: "throw",
  max_result_bytes: JOIN_CANDIDATE_LIMITS.maxBytes,
  output_format_json_quote_64bit_integers: 1,
});

/**
 * Physical reads/sets/joins are bounded and overflow throws; never retries without caps.
 * A `readonly = 1` profile refuses per-query settings, so its own limits bound the probes.
 * One deadline covers the access-profile preflight and every probe made with the result:
 * a candidate run, or one check_join call.
 */
export async function boundedJoinQuery<C extends ClickHouseTarget>(
  credentials: C,
  queryClickHouse: ClickHouseQuery<C>,
): Promise<JoinQuery> {
  const deadlineMs = Date.now() + JOIN_CANDIDATE_LIMITS.deadlineMs;
  let bounds: CheckQueryBounds | undefined;
  try {
    const profile = parseAccessProfile(
      await queryClickHouse(credentials, ACCESS_PROFILE_QUERY, {
        maxBytes: 8192,
        timeoutMs: JOIN_CANDIDATE_LIMITS.timeoutMs,
        deadlineMs: Math.min(deadlineMs, Date.now() + JOIN_CANDIDATE_LIMITS.timeoutMs),
      }),
    );
    if (profile) bounds = checkQueryBounds(profile, credentials);
  } catch {
    /* Coverage remains skipped if no bounded query can be made. */
  }
  return (sql, timeoutMs, limits) => {
    if (!bounds) throw new JoinCheckRefused("Couldn't read this connection's settings profile.");
    if (bounds.kind === "unbounded") throw new JoinCheckRefused(bounds.reason);
    const options = {
      maxBytes: JOIN_CANDIDATE_LIMITS.maxBytes,
      timeoutMs,
      deadlineMs: Math.min(deadlineMs, Date.now() + timeoutMs),
    };
    // readonly 1 refuses any per-query setting: the profile's own limits apply.
    if (bounds.kind === "profile") return queryClickHouse(credentials, sql, options);
    return queryClickHouse(credentials, sql, {
      ...options,
      settings: joinQuerySettings(timeoutMs, limits, checkMemoryBytes(sql)),
    });
  };
}

export async function verifyJoinCandidates<C extends ClickHouseTarget>(
  credentials: C,
  queryClickHouse: ClickHouseQuery<C>,
  schema: DiscoveredSchema,
  tables: readonly string[],
  hints: readonly JoinHint[] = [],
) {
  return checkJoinCandidates(
    schema,
    tables,
    await boundedJoinQuery(credentials, queryClickHouse),
    hints,
  );
}
