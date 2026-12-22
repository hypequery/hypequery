import {
  ACCESS_PROFILE_QUERY,
  checkQueryBounds,
  parseAccessProfile,
  type CheckQueryBounds,
} from "./access-profile";
import type { ClickHouseQuery } from "./clickhouse-query";
import { CHECK_BLOCK_ROWS } from "./measure-check-types";
import type { ClickHouseTarget } from "./connection-input";
import type { DiscoveredSchema } from "./introspection";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import {
  COLUMN_SEMANTICS_LIMITS as limits,
  runColumnSemantics,
  type UnitBinding,
} from "./column-semantics";

export async function verifyColumnSemantics<C extends ClickHouseTarget>(
  credentials: C,
  queryClickHouse: ClickHouseQuery<C>,
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
  tables: readonly string[],
  bindings: readonly UnitBinding[] = [],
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
  return runColumnSemantics(
    schema,
    contract,
    tables,
    (sql) => {
      if (!bounds) throw new Error("Couldn't read this connection's settings profile.");
      if (bounds.kind === "unbounded") throw new Error(bounds.reason);
      if (bounds.kind === "profile")
        // readonly 1 refuses any per-query setting: the profile's own limits apply.
        return queryClickHouse(credentials, sql, {
          maxBytes: limits.maxBytes,
          timeoutMs: limits.timeoutMs,
          deadlineMs: Math.min(deadlineMs, Date.now() + limits.timeoutMs),
        });
      return queryClickHouse(credentials, sql, {
        maxBytes: limits.maxBytes,
        timeoutMs: limits.timeoutMs,
        deadlineMs: Math.min(deadlineMs, Date.now() + limits.timeoutMs),
        settings: {
          readonly: 2,
          cancel_http_readonly_queries_on_client_close: 1,
          max_execution_time: limits.timeoutMs / 1000,
          timeout_overflow_mode: "throw",
          max_threads: 2,
          max_block_size: CHECK_BLOCK_ROWS,
          max_memory_usage: 128 * 1024 ** 2,
          max_rows_to_read: 100_000,
          max_bytes_to_read: 32 * 1024 ** 2,
          read_overflow_mode: "throw",
          max_rows_to_group_by: limits.rows,
          group_by_overflow_mode: "throw",
          max_result_rows: 1,
          max_result_bytes: limits.maxBytes,
          result_overflow_mode: "throw",
          output_format_json_quote_64bit_integers: 1,
        },
      });
    },
    Date.now,
    bindings,
  );
}
