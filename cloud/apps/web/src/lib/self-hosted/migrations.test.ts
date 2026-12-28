import { describe, expect, it } from "vitest";

import {
  ExecutorRoleMissingError,
  applyMigrations,
  executorGrantStatements,
  migratesAtStartup,
  migrationSettingProblems,
  type MigrationSession,
  underStartupLock,
} from "./migrations";

function session(options: { roles?: string[]; failMigration?: boolean } = {}) {
  const calls: string[] = [];
  const fake: MigrationSession = {
    async query(sql, parameters) {
      calls.push(parameters?.length ? `${sql} <- ${parameters.join(",")}` : sql);
      if (sql.includes("pg_roles")) {
        return (options.roles ?? []).includes(String(parameters?.[0])) ? [{ "?column?": 1 }] : [];
      }
      return [];
    },
    async migrate() {
      calls.push("migrate");
      if (options.failMigration) throw new Error("relation already exists");
    },
    async close() {
      calls.push("close");
    },
  };
  return { fake, calls };
}

const migrateUnderLock = (fake: MigrationSession, options: { executorRole: string | null }) =>
  underStartupLock(fake, () => applyMigrations(fake, options));

describe("migrations at start-up", () => {
  it("is on unless the operator turns it off", () => {
    expect(migratesAtStartup({})).toBe(true);
    expect(migratesAtStartup({ HYPEQUERY_AUTO_MIGRATION_DISABLED: "false" })).toBe(true);
    expect(migratesAtStartup({ HYPEQUERY_AUTO_MIGRATION_DISABLED: "true" })).toBe(false);
  });

  it("refuses a switch that isn't a boolean and a role that isn't a name", () => {
    expect(migrationSettingProblems({})).toEqual([]);
    expect(
      migrationSettingProblems({
        HYPEQUERY_AUTO_MIGRATION_DISABLED: "yes",
        HYPEQUERY_EXECUTOR_DATABASE_ROLE: 'executor"; DROP TABLE "user',
      }),
    ).toHaveLength(2);
  });

  it("grants the executor SELECT on its tables and nothing else", () => {
    const statements = executorGrantStatements("hypequery_executor");
    expect(statements).toEqual([
      'GRANT USAGE ON SCHEMA public TO "hypequery_executor"',
      'GRANT SELECT ON "project", "deployment_activation", "deployment_release", "deployment_bundle", "deployment_draft", "clickhouse_connection", "encrypted_secret", "legacy_environment_binding" TO "hypequery_executor"',
    ]);
    expect(statements.join(" ")).not.toMatch(/INSERT|UPDATE|DELETE|ALL/);
    expect(() => executorGrantStatements('x"; DROP')).toThrow();
  });

  it("migrates and grants while holding the lock, then releases it", async () => {
    const { fake, calls } = session({ roles: ["hypequery_executor"] });
    await migrateUnderLock(fake, { executorRole: "hypequery_executor" });
    expect(calls[0]).toMatch(/pg_advisory_lock/);
    expect(calls[1]).toBe("migrate");
    expect(calls.filter((call) => call.startsWith("GRANT"))).toHaveLength(2);
    expect(calls.at(-1)).toMatch(/pg_advisory_unlock/);
  });

  it("grants nothing when no executor role is named", async () => {
    const { fake, calls } = session();
    await migrateUnderLock(fake, { executorRole: null });
    expect(calls.some((call) => call.startsWith("GRANT"))).toBe(false);
  });

  it("names a missing executor role and still releases the lock", async () => {
    const { fake, calls } = session();
    await expect(migrateUnderLock(fake, { executorRole: "hypequery_executor" })).rejects.toThrow(
      ExecutorRoleMissingError,
    );
    expect(calls.at(-1)).toMatch(/pg_advisory_unlock/);
  });

  it("releases the lock when a migration fails", async () => {
    const { fake, calls } = session({ failMigration: true });
    await expect(migrateUnderLock(fake, { executorRole: null })).rejects.toThrow(/already exists/);
    expect(calls.at(-1)).toMatch(/pg_advisory_unlock/);
  });

  it("reports the migration's own failure when the connection is gone too", async () => {
    const { fake } = session({ failMigration: true });
    const query = fake.query.bind(fake);
    fake.query = async (sql, parameters) => {
      if (sql.includes("unlock")) throw new Error("Connection terminated");
      return query(sql, parameters);
    };
    await expect(migrateUnderLock(fake, { executorRole: null })).rejects.toThrow(
      "relation already exists",
    );
  });
});
