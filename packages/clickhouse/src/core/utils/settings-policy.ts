import type { ClickHouseSettings } from '../../types/clickhouse-settings.js';
import { emitProcessWarning } from './process-warning.js';

/**
 * Query-level ClickHouse settings hypequery treats as ordinary application
 * settings: resource limits, result formats, joins, caching, inserts and the
 * settings the built-in adapter sends itself. Anything else (experimental
 * features, settings that change server behaviour broadly) is reported by a
 * settings policy. Extend the list per adapter with `settingsPolicy.allow`.
 */
export const DEFAULT_ALLOWED_SETTINGS: readonly string[] = Object.freeze([
  // Access and cancellation
  'readonly',
  'cancel_http_readonly_queries_on_client_close',
  // Resource limits
  'max_execution_time',
  'timeout_overflow_mode',
  'max_threads',
  'max_memory_usage',
  'max_result_rows',
  'max_result_bytes',
  'result_overflow_mode',
  'max_rows_to_read',
  'max_bytes_to_read',
  'read_overflow_mode',
  'max_rows_to_group_by',
  'group_by_overflow_mode',
  'max_bytes_before_external_group_by',
  'max_bytes_before_external_sort',
  'max_block_size',
  'priority',
  // Result and input formats
  'output_format_json_quote_64bit_integers',
  'output_format_json_quote_denormals',
  'output_format_json_quote_decimals',
  'output_format_json_named_tuples_as_objects',
  'output_format_arrow_compression_method',
  'date_time_output_format',
  'date_time_input_format',
  'session_timezone',
  // Query semantics
  'final',
  'do_not_merge_across_partitions_select_final',
  'optimize_move_to_prewhere_if_final',
  'count_distinct_implementation',
  'join_use_nulls',
  'join_algorithm',
  'join_default_strictness',
  'prefer_column_name_to_alias',
  'optimize_read_in_order',
  'optimize_use_projections',
  'enable_analyzer',
  'allow_experimental_analyzer',
  // Query cache
  'use_query_cache',
  'query_cache_ttl',
  // Inserts
  'async_insert',
  'wait_for_async_insert',
  'async_insert_busy_timeout_ms',
  'async_insert_busy_timeout_min_ms',
  'async_insert_busy_timeout_max_ms',
  'async_insert_use_adaptive_busy_timeout',
  'async_insert_max_data_size',
  'insert_deduplicate',
  // HTTP transport
  'enable_http_compression',
  'send_progress_in_http_headers',
  'http_headers_progress_interval_ms',
  'wait_end_of_query',
  // Observability
  'log_comment',
]);

export interface SettingsPolicy {
  /**
   * `enforce` (the default) rejects a query that sends an unlisted setting;
   * `warn` sends it and emits one process warning per name; `off` checks nothing.
   */
  mode?: 'off' | 'warn' | 'enforce';
  /** Setting names to allow on top of {@link DEFAULT_ALLOWED_SETTINGS}. */
  allow?: readonly string[];
}

export const SETTINGS_POLICY_WARNING_CODE = 'HYPEQUERY_UNLISTED_SETTING';

export type SettingsChecker = (settings: ClickHouseSettings | undefined) => void;

/** Returns a checker for the settings a query sends. Enforces the allowlist unless the policy says otherwise. */
export function createSettingsChecker(policy: SettingsPolicy = {}): SettingsChecker {
  const mode = policy.mode ?? 'enforce';
  if (mode === 'off') return () => {};
  const allowed = new Set([...DEFAULT_ALLOWED_SETTINGS, ...(policy.allow ?? [])]);
  const warned = new Set<string>();

  return settings => {
    if (!settings) return;
    const unlisted = Object.keys(settings).filter(
      name => !allowed.has(name) && (settings as Record<string, unknown>)[name] !== undefined,
    );
    if (unlisted.length === 0) return;

    if (mode === 'enforce') {
      throw new Error(
        `ClickHouse setting${unlisted.length > 1 ? 's' : ''} ${unlisted.map(name => `"${name}"`).join(', ')} ` +
        `${unlisted.length > 1 ? 'are' : 'is'} not on the settings allowlist. Add ${unlisted.length > 1 ? 'them' : 'it'} to settingsPolicy.allow to send ${unlisted.length > 1 ? 'them' : 'it'}.`,
      );
    }
    for (const name of unlisted) {
      if (warned.has(name)) continue;
      warned.add(name);
      emitProcessWarning(
        `ClickHouse setting "${name}" is not on hypequery's settings allowlist. ` +
        'It is still sent; add it to settingsPolicy.allow to silence this warning.',
        SETTINGS_POLICY_WARNING_CODE,
      );
    }
  };
}
