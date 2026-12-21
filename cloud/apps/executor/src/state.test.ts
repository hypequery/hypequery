import { describe, expect, it } from "vitest";
import {
  EXECUTOR_TABLES,
  KMS_CONTEXT_VERSION_PROBE_SQL,
  MAX_QUERY_SECONDS_PROBE_SQL,
  probeStateReadiness,
  type SqlClient,
} from "./state.js";

function recordingSql(missing?: string): SqlClient & { statements: string[] } {
  const statements: string[] = [];
  return {
    statements,
    async query<T>(text: string) {
      statements.push(text);
      if (missing && text.includes(` ${missing} `)) {
        throw new Error(`permission denied for table ${missing}`);
      }
      return { rows: [] as T[] };
    },
  };
}

describe("executor state readiness", () => {
  it("reads nothing from every table the executor queries", async () => {
    const sql = recordingSql();

    await probeStateReadiness(sql);

    expect(sql.statements).toEqual([
      ...EXECUTOR_TABLES.map((table) => `SELECT 1 FROM ${table} LIMIT 0`),
      KMS_CONTEXT_VERSION_PROBE_SQL,
      MAX_QUERY_SECONDS_PROBE_SQL,
    ]);
    expect([...EXECUTOR_TABLES].sort()).toEqual([
      "clickhouse_connection",
      "deployment_activation",
      "deployment_bundle",
      "deployment_draft",
      "deployment_release",
      "encrypted_secret",
      "legacy_environment_binding",
      "project",
    ]);
  });

  // A build ahead of migration 0074 must not take traffic: every connection
  // lookup selects the column.
  it("fails while encrypted_secret has no kms_context_version column", async () => {
    const sql: SqlClient = {
      async query<T>(text: string) {
        if (text.includes("kms_context_version")) {
          throw new Error('column "kms_context_version" does not exist');
        }
        return { rows: [] as T[] };
      },
    };
    await expect(probeStateReadiness(sql)).rejects.toThrow("kms_context_version");
  });

  // The same for migration 0101's maximum query time.
  it("fails while clickhouse_connection has no max_query_seconds column", async () => {
    const sql: SqlClient = {
      async query<T>(text: string) {
        if (text.includes("max_query_seconds")) {
          throw new Error('column "max_query_seconds" does not exist');
        }
        return { rows: [] as T[] };
      },
    };
    await expect(probeStateReadiness(sql)).rejects.toThrow("max_query_seconds");
  });

  it("fails when any one table is not readable", async () => {
    await expect(probeStateReadiness(recordingSql("legacy_environment_binding"))).rejects.toThrow(
      "legacy_environment_binding",
    );
  });
});
