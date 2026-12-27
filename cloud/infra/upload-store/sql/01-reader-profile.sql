-- CSV-01 (decision 0023 §2): limits every per-project reader `up_<hex>` runs
-- under. The ingest worker creates each reader with
-- `SETTINGS PROFILE 'hq_upload_reader'`; the quota applies to every user except
-- the admin users below, keyed by user so one project can't spend another's.
-- Idempotent: run on every store, and again after editing a limit.
CREATE SETTINGS PROFILE OR REPLACE hq_upload_reader SETTINGS
  readonly = 1 CONST,
  allow_ddl = 0 CONST,
  allow_introspection_functions = 0 CONST,
  -- readonly = 1 refuses the executor's per-query limits, so the profile carries
  -- them: at or below DEFAULT_QUERY_LIMITS (packages/onboard-engine
  -- query-limits.ts), or Cloud's checks treat the reader as unbounded and
  -- refuse to verify measures (checkQueryBounds in access-profile.ts).
  cancel_http_readonly_queries_on_client_close = 1,
  output_format_json_quote_64bit_integers = 1,
  max_execution_time = 25,
  timeout_overflow_mode = 'throw',
  max_memory_usage = 2000000000,
  max_threads = 4,
  max_result_rows = 20000,
  max_result_bytes = 67108864,
  result_overflow_mode = 'throw',
  max_rows_to_read = 500000000,
  max_concurrent_queries_for_user = 8;

CREATE QUOTA OR REPLACE hq_upload_reader
  KEYED BY user_name
  FOR INTERVAL 1 minute MAX queries = 120, errors = 60,
  FOR INTERVAL 1 hour MAX queries = 3000, read_rows = 5000000000, execution_time = 1800
  TO ALL EXCEPT default, hq_ingest;

-- Readers never see other users' queries. Unless the service runs with
-- `select_from_system_db_requires_grant`, every user may read `system`, and a
-- REVOKE can't take that implicit grant away (ClickHouse re-adds it), so a row
-- policy hides these tables' rows instead: it works with the setting on or off,
-- and covers readers created later. Permissive and TO ALL, so every other user
-- (default, hq_ingest, Cloud's own) keeps seeing every row; a reader (`up_…`,
-- only ever created by the ingest worker) sees none. The runbook's Verify
-- section checks it on each store.
-- ClickHouse Cloud refuses this statement: its `default` user can't create a
-- row policy on `system` tables. Cloud requires a grant to read them, so a
-- reader is denied outright, and scripts/upload-store-add.mjs proves that with
-- a throwaway reader before it carries on without the policy.
CREATE ROW POLICY OR REPLACE hq_upload_reader_hidden ON
  system.query_log, system.query_thread_log, system.query_views_log, system.processes,
  system.processors_profile_log, system.session_log, system.text_log, system.trace_log,
  system.part_log, system.asynchronous_insert_log, system.opentelemetry_span_log,
  system.query_metric_log, system.error_log, system.blob_storage_log, system.backup_log
  USING NOT startsWith(currentUser(), 'up_')
  TO ALL;
