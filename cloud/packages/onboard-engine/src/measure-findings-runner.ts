import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import {
  ACCESS_PROFILE_QUERY,
  checkQueryBounds,
  parseAccessProfile,
  type CheckQueryBounds,
} from "./access-profile";
import type { ClickHouseTarget } from "./connection-input";
import type { DiscoveredSchema } from "./introspection";
import { CHECK_BLOCK_ROWS } from "./measure-check-types";
import { MEASURE_FINDING_LIMITS as limits } from "./measure-findings-sql";
import { runMeasureFindings } from "./measure-findings";
import type { ClickHouseQuery } from "./clickhouse-query";

/** Measure checks on one selected table, read-only and capped like the other onboarding checks. */
export async function verifyMeasureFindings<C extends ClickHouseTarget>(
  credentials: C,
  queryClickHouse: ClickHouseQuery<C>,
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
  table: string,
  selected: readonly string[],
) {
  const deadlineMs = Date.now() + limits.deadlineMs;
  let bounds: CheckQueryBounds | undefined;
  try {
    const profile = parseAccessProfile(
      await queryClickHouse(credentials, ACCESS_PROFILE_QUERY, {
        maxBytes: 8192,
        timeoutMs: limits.timeoutMs,
        deadlineMs: Math.min(deadlineMs, Date.now() + limits.timeoutMs),
      }),
    );
    if (profile) bounds = checkQueryBounds(profile, credentials);
  } catch {
    /* No data probes when the profile can't be read. */
  }
  return runMeasureFindings({
    schema,
    contract,
    table,
    selected,
    query: (sql) => {
      if (!bounds) throw new Error("this connection's settings profile couldn't be read");
      if (bounds.kind === "unbounded") throw new Error(bounds.reason);
      const options = {
        maxBytes: limits.maxBytes,
        timeoutMs: limits.timeoutMs,
        deadlineMs: Math.min(deadlineMs, Date.now() + limits.timeoutMs),
      };
      // readonly 1 refuses any per-query setting: the profile's own limits apply.
      if (bounds.kind === "profile") return queryClickHouse(credentials, sql, options);
      return queryClickHouse(credentials, sql, {
        ...options,
        settings: {
          readonly: 2,
          cancel_http_readonly_queries_on_client_close: 1,
          max_execution_time: limits.timeoutMs / 1000,
          timeout_overflow_mode: "throw",
          max_threads: 2,
          max_block_size: CHECK_BLOCK_ROWS,
          max_memory_usage: 128 * 1024 ** 2,
          // Flag counts read one narrow column of tables up to fullScanRows rows.
          max_rows_to_read: limits.fullScanRows + limits.parentRows + limits.flagKeys,
          max_bytes_to_read: 64 * 1024 ** 2,
          read_overflow_mode: "throw",
          max_rows_to_group_by: limits.sampleRows,
          group_by_overflow_mode: "throw",
          max_result_rows: 1,
          max_result_bytes: limits.maxBytes,
          result_overflow_mode: "throw",
          output_format_json_quote_64bit_integers: 1,
        },
      });
    },
  });
}
