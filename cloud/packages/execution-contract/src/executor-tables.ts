/**
 * Every table the executor reads, and so every table its read-only role is
 * granted `SELECT` on (decision 0008). The web service grants them at start-up
 * on a self-hosted instance. The executor's readiness check probes each.
 */
export const EXECUTOR_TABLES = Object.freeze([
  "project",
  "deployment_activation",
  "deployment_release",
  "deployment_bundle",
  "deployment_draft",
  "clickhouse_connection",
  "encrypted_secret",
  "legacy_environment_binding",
] as const);
