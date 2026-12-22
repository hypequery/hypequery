import { describe, expect, it } from "vitest";
import { uploadReaderPasswordHash } from "@hypequery/onboard-engine/upload-store";
import { ClickHouseError, type StoreAdmin } from "./clickhouse-admin.js";
import type { IngestSql, UploadJob } from "./jobs.js";
import { leaseNextJob, nextJobDueInMs } from "./jobs.js";
import { provisionSql } from "./load.js";
import type { UploadObjects } from "./s3.js";
import { backoffMs, processJob, startIngestLoop, type WorkerDependencies } from "./worker.js";

const PROJECT = "018f2c6e-7b1a-7d90-8123-456789abcdef";
const DB = "up_018f2c6e7b1a7d908123456789abcdef";
const HASH = uploadReaderPasswordHash("secret", "0123456789abcdef0123456789abcdef");

function job(overrides: Partial<UploadJob> = {}): UploadJob {
  return {
    id: "job-1",
    organizationId: "org-1",
    projectId: PROJECT,
    storeId: "local",
    kind: "load",
    mode: "new",
    targetUploadId: null,
    status: "loading",
    filename: "Sales 2026.csv",
    format: "CSV",
    objectKey: `uploads/${PROJECT}/job-1.csv`,
    asText: false,
    tableName: null,
    columns: null,
    readerPasswordSha256: HASH.sha256,
    readerPasswordSalt: HASH.salt,
    attempts: 1,
    ...overrides,
  };
}

/** Postgres: records every statement; answers by the first matching rule. */
function fakeSql(rules: [RegExp, (values: readonly unknown[]) => unknown[]][] = []) {
  const calls: { text: string; values: readonly unknown[] }[] = [];
  const sql: IngestSql = {
    async query<T>(text: string, values: readonly unknown[] = []) {
      calls.push({ text, values });
      for (const [pattern, answer] of rules) {
        if (pattern.test(text)) return { rows: answer(values) as T[] };
      }
      // Guarded updates succeed; selects find nothing.
      return { rows: (/^\s*(UPDATE|WITH)/.test(text) ? [{ id: "job-1" }] : []) as T[] };
    },
  };
  const updates = (pattern: RegExp) => calls.filter((call) => pattern.test(call.text));
  return { sql, calls, updates };
}

interface AdminScript {
  tables?: string[];
  describe?: [string, string][];
  samples?: (string | null)[][];
  fileRows?: number;
  tableRows?: number;
  fail?: (sql: string) => Error | undefined;
}

function fakeAdmin(script: AdminScript = {}) {
  const statements: string[] = [];
  const tables = new Set(script.tables ?? []);
  const admin: StoreAdmin = {
    async command(sql) {
      statements.push(sql);
      const error = script.fail?.(sql);
      if (error) throw error;
      const created = /^CREATE TABLE `\w+`\.`(\w+)`/.exec(sql)?.[1];
      if (created) tables.add(created);
      const dropped = /^DROP TABLE IF EXISTS `\w+`\.`(\w+)`/.exec(sql)?.[1];
      if (dropped) tables.delete(dropped);
    },
    async rows<T extends readonly unknown[]>(sql: string) {
      statements.push(sql);
      const error = script.fail?.(sql);
      if (error) throw error;
      if (sql.startsWith("DESC ")) {
        return (script.describe ?? [
          ["c1", "Nullable(Int64)"],
          ["c2", "Nullable(String)"],
        ]) as unknown as T[];
      }
      if (/^SELECT c\d/.test(sql)) return (script.samples ?? []) as unknown as T[];
      if (/^SELECT 1 FROM system\.tables/.test(sql)) {
        const name = /name = '(\w+)'/.exec(sql)?.[1] ?? "";
        return (tables.has(name) ? [[1]] : []) as unknown as T[];
      }
      if (/^SELECT name FROM system\.tables/.test(sql)) {
        return [...tables].map((name) => [name]) as unknown as T[];
      }
      if (/^SELECT count\(\) FROM s3\(/.test(sql))
        return [[String(script.fileRows ?? 2)]] as unknown as T[];
      if (/^SELECT count\(\) FROM `/.test(sql)) {
        return [[String(script.tableRows ?? script.fileRows ?? 2)]] as unknown as T[];
      }
      return [];
    },
    async objects() {
      return [];
    },
  };
  return { admin, statements, tables };
}

function fakeObjects(present = true, header = "id,Name\n1,a\n") {
  const deleted: string[] = [];
  let exists = present;
  const objects: UploadObjects = {
    async readStart() {
      return exists ? new TextEncoder().encode(header) : null;
    },
    async exists() {
      return exists;
    },
    async delete(key) {
      deleted.push(key);
      exists = false;
    },
  };
  return { objects, deleted };
}

function deps(
  sql: IngestSql,
  admin: StoreAdmin,
  objects: UploadObjects,
  logs: unknown[] = [],
): WorkerDependencies {
  return {
    sql,
    admin: () => admin,
    objects,
    source:
      () =>
      ({ format, structure }) =>
        `s3('http://s3/b/k', '${format}'${structure ? `, '${structure}'` : ""})`,
    owner: "worker-1",
    leaseMs: 60_000,
    maxAttempts: 3,
    log: (level, message, event) => logs.push({ level, message, ...event }),
    backoff: (attempts) => attempts * 1000,
  };
}

const statusUpdate = /SET status = 'loaded'/;

describe("nextJobDueInMs", () => {
  const due = (ms: string | number | null) =>
    nextJobDueInMs(fakeSql([[/FROM csv_upload/, () => [{ ms }]]]).sql);

  it("is null for an empty queue, which Postgres answers with one NULL row", async () => {
    expect(await due(null)).toBeNull();
    const { sql, calls } = fakeSql([[/FROM csv_upload/, () => [{ ms: null }]]]);
    await nextJobDueInMs(sql);
    // GREATEST(0, NULL) is 0 in Postgres: wrapping the aggregate in it made an
    // empty queue look like a job due now, and the Cloud Run job never exited.
    expect(calls[0]!.text).not.toMatch(/GREATEST\(\s*0\s*,/);
  });

  it("is 0 for an overdue job and the wait for a later one", async () => {
    expect(await due("-4200")).toBe(0);
    expect(await due("90000")).toBe(90_000);
    expect(await due(0)).toBe(0);
  });
});

describe("leaseNextJob", () => {
  it("takes one due row with SKIP LOCKED and returns it", async () => {
    const { sql, calls } = fakeSql([[/UPDATE csv_upload/, () => [job()]]]);
    expect(await leaseNextJob(sql, "worker-1", 60_000)).toMatchObject({ id: "job-1" });
    const [{ text, values }] = calls as [{ text: string; values: unknown[] }];
    expect(text).toMatch(/FOR UPDATE SKIP LOCKED/);
    expect(text).toMatch(/next_attempt_at <= now\(\)/);
    // Appends and replaces are a kind of their own, which a worker from
    // before append and replace (it leases `kind = 'load'` only) never takes.
    expect(text).toMatch(/status = 'queued' AND kind IN \('load', 'load_into'\)/);
    expect(text).toMatch(/lease_expires_at < now\(\)/);
    expect(text).toMatch(/attempts = attempts \+ 1/);
    expect(values).toEqual(["worker-1", 60_000]);
  });

  it("returns null when nothing is due", async () => {
    const { sql } = fakeSql([[/UPDATE csv_upload/, () => []]]);
    expect(await leaseNextJob(sql, "worker-1", 60_000)).toBeNull();
  });
});

describe("processJob: load", () => {
  it("provisions, maps, creates, loads, checks the count and deletes the object", async () => {
    const { sql, updates } = fakeSql();
    const { admin, statements } = fakeAdmin({ fileRows: 2 });
    const { objects, deleted } = fakeObjects();
    expect(await processJob(deps(sql, admin, objects), job())).toBe("loaded");

    expect(statements.slice(0, 5)).toEqual(provisionSql(DB, HASH));
    expect(statements).toContain(
      `CREATE TABLE \`${DB}\`.\`sales_2026\` (\`id\` Nullable(Int64), \`name\` Nullable(String)) ENGINE = MergeTree ORDER BY tuple()`,
    );
    const assign = updates(/SET table_name/)[0]!;
    expect(assign.values.slice(2, 3)).toEqual(["sales_2026"]);
    expect(JSON.parse(assign.values[3] as string)).toEqual([
      { name: "id", source: "id", type: "Nullable(Int64)", asText: false },
      { name: "name", source: "Name", type: "Nullable(String)", asText: false },
    ]);
    // The name is saved before CREATE, so a retry reuses it.
    const order = statements.findIndex((s) => s.startsWith("CREATE TABLE"));
    expect(order).toBeGreaterThan(-1);
    expect(deleted).toEqual([job().objectKey]);
    expect(updates(statusUpdate)[0]!.values).toEqual(["job-1", "worker-1", 2, null]);
  });

  it("validates the reader hash before any SQL", async () => {
    const { sql, updates } = fakeSql();
    const { admin, statements } = fakeAdmin();
    const result = await processJob(
      deps(sql, admin, fakeObjects().objects),
      job({ readerPasswordSha256: "x' IDENTIFIED WITH no_password --" }),
    );
    expect(result).toBe("failed");
    expect(statements).toEqual([]);
    expect(updates(/SET status = 'failed'/)[0]!.values.slice(2, 3)).toEqual(["internal"]);
  });

  it("refuses a salt that isn't hex", () => {
    expect(() =>
      provisionSql(DB, { sha256: HASH.sha256, salt: "'; DROP USER x; --aaaa" }),
    ).toThrow();
  });

  it("names unused positions the reader can't misuse", () => {
    expect(provisionSql(DB, HASH)).toEqual([
      `CREATE DATABASE IF NOT EXISTS \`${DB}\``,
      `CREATE USER IF NOT EXISTS \`${DB}\` IDENTIFIED WITH sha256_hash BY '${HASH.sha256}' SALT '${HASH.salt}' SETTINGS PROFILE 'hq_upload_reader'`,
      `ALTER USER \`${DB}\` IDENTIFIED WITH sha256_hash BY '${HASH.sha256}' SALT '${HASH.salt}'`,
      `ALTER USER \`${DB}\` SETTINGS PROFILE 'hq_upload_reader'`,
      `GRANT SELECT ON \`${DB}\`.* TO \`${DB}\``,
    ]);
  });

  it("fails a value that doesn't fit, drops the partial table and keeps the object", async () => {
    const { sql, updates } = fakeSql();
    const { admin, tables } = fakeAdmin({
      fail: (s) =>
        s.startsWith("INSERT") ? new ClickHouseError(27, 500, "Cannot parse input") : undefined,
    });
    const { objects, deleted } = fakeObjects();
    expect(await processJob(deps(sql, admin, objects), job())).toBe("failed");
    expect(updates(/SET status = 'failed'/)[0]!.values.slice(2, 3)).toEqual(["value-mismatch"]);
    expect(tables.has("sales_2026")).toBe(false);
    expect(deleted).toEqual([]);
  });

  it("fails a row-count mismatch", async () => {
    const { sql, updates } = fakeSql();
    const { admin, tables } = fakeAdmin({ fileRows: 3, tableRows: 2 });
    const { objects, deleted } = fakeObjects();
    expect(await processJob(deps(sql, admin, objects), job())).toBe("failed");
    expect(updates(/SET status = 'failed'/)[0]!.values.slice(2, 3)).toEqual(["row-count-mismatch"]);
    expect(tables.size).toBe(0);
    expect(deleted).toEqual([]);
  });

  it("fails a file with no header row with the mapping's code", async () => {
    const { sql, updates } = fakeSql();
    const { admin } = fakeAdmin();
    const { objects } = fakeObjects(true, "no newline at all");
    expect(await processJob(deps(sql, admin, objects), job())).toBe("failed");
    expect(updates(/SET status = 'failed'/)[0]!.values.slice(2, 3)).toEqual(["no-header"]);
  });

  it("loads every column as text when asked", async () => {
    const { sql } = fakeSql();
    const { admin, statements } = fakeAdmin();
    await processJob(deps(sql, admin, fakeObjects().objects), job({ asText: true }));
    expect(statements.some((s) => /^SELECT c\d/.test(s))).toBe(false);
    expect(statements).toContain(
      `CREATE TABLE \`${DB}\`.\`sales_2026\` (\`id\` Nullable(String), \`name\` Nullable(String)) ENGINE = MergeTree ORDER BY tuple()`,
    );
  });

  it("retries a transient failure with backoff, back in the queue", async () => {
    const { sql, updates } = fakeSql();
    const logs: Record<string, unknown>[] = [];
    const { admin } = fakeAdmin({
      fail: (s) => (s.startsWith("DESC") ? new ClickHouseError(209, 500, "Timeout") : undefined),
    });
    const result = await processJob(
      deps(sql, admin, fakeObjects().objects, logs),
      job({ attempts: 2 }),
    );
    expect(result).toBe("retry");
    const retry = updates(/next_attempt_at = now\(\)/)[0]!;
    expect(retry.text).toMatch(/WHEN status = 'loading' THEN 'queued'/);
    expect(retry.values).toEqual(["job-1", "worker-1", 2000]);
    expect(logs.at(-1)).toMatchObject({ event: "ingest_job_retry", clickhouseCode: 209 });
    // Only codes reach the log, never ClickHouse's message.
    expect(JSON.stringify(logs)).not.toMatch(/Timeout/);
  });

  it("retries a network error", async () => {
    const { sql } = fakeSql();
    const { admin } = fakeAdmin({
      fail: () => Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    });
    expect(await processJob(deps(sql, admin, fakeObjects().objects), job())).toBe("retry");
  });

  it("gives up after the maximum attempts", async () => {
    const { sql, updates } = fakeSql();
    const { admin, statements } = fakeAdmin();
    expect(await processJob(deps(sql, admin, fakeObjects().objects), job({ attempts: 4 }))).toBe(
      "failed",
    );
    expect(statements).toEqual([]);
    expect(updates(/SET status = 'failed'/)[0]!.values.slice(2, 3)).toEqual(["load-failed"]);
  });

  it("on retry reuses the saved table name and drops a partial table first", async () => {
    const { sql, updates } = fakeSql();
    const { admin, statements } = fakeAdmin({ tables: ["sales_2026"] });
    await processJob(
      deps(sql, admin, fakeObjects().objects),
      job({ tableName: "sales_2026", attempts: 2 }),
    );
    const drop = statements.indexOf(`DROP TABLE IF EXISTS \`${DB}\`.\`sales_2026\` SYNC`);
    const create = statements.findIndex((s) =>
      s.startsWith(`CREATE TABLE \`${DB}\`.\`sales_2026\``),
    );
    expect(drop).toBeGreaterThan(-1);
    expect(create).toBeGreaterThan(drop);
    expect(updates(statusUpdate)).toHaveLength(1);
  });

  it("finishes a load whose table is complete and object already deleted", async () => {
    const { sql, updates } = fakeSql();
    const { admin, statements } = fakeAdmin({ tables: ["sales_2026"], tableRows: 5 });
    const result = await processJob(
      deps(sql, admin, fakeObjects(false).objects),
      job({ tableName: "sales_2026", attempts: 2 }),
    );
    expect(result).toBe("loaded");
    expect(statements.some((s) => s.startsWith("CREATE") || s.startsWith("INSERT"))).toBe(false);
    expect(updates(statusUpdate)[0]!.values).toEqual(["job-1", "worker-1", 5, null]);
  });

  it("fails when the object never arrived", async () => {
    const { sql, updates } = fakeSql();
    const { admin } = fakeAdmin();
    expect(await processJob(deps(sql, admin, fakeObjects(false).objects), job())).toBe("failed");
    expect(updates(/SET status = 'failed'/)[0]!.values.slice(2, 3)).toEqual(["file-missing"]);
  });

  it("picks a free name when a concurrent load took it", async () => {
    const { sql, updates } = fakeSql();
    let first = true;
    const { admin } = fakeAdmin({
      fail: (s) => {
        if (s.startsWith("CREATE TABLE") && first) {
          first = false;
          return new ClickHouseError(57, 500, "Table already exists");
        }
        return undefined;
      },
    });
    expect(await processJob(deps(sql, admin, fakeObjects().objects), job())).toBe("loaded");
    expect(updates(/SET table_name/).map((u) => u.values[2])).toEqual([
      "sales_2026",
      "sales_2026_2",
    ]);
  });

  it("avoids names other rows of the project hold", async () => {
    const { sql, updates } = fakeSql([[/SELECT table_name/, () => [{ tableName: "sales_2026" }]]]);
    const { admin } = fakeAdmin();
    await processJob(deps(sql, admin, fakeObjects().objects), job());
    expect(updates(/SET table_name/)[0]!.values[2]).toBe("sales_2026_2");
  });

  it("stops when the project is being deleted", async () => {
    const { sql, updates } = fakeSql([[/kind = 'drop_project'/, () => [{ id: "drop" }]]]);
    const { admin, statements } = fakeAdmin();
    expect(await processJob(deps(sql, admin, fakeObjects().objects), job())).toBe("cancelled");
    expect(statements).toEqual([]);
    // Queued for later, not released: a released `loading` row would be leased
    // again at once, ahead of the drop.
    const [retry] = updates(/lease_owner = NULL/);
    expect(updates(/lease_owner = NULL/)).toHaveLength(1);
    expect(retry!.text).toMatch(/next_attempt_at = now\(\) \+/);
    expect(retry!.text).toMatch(/THEN 'queued'/);
  });

  it("lets go when the row changed under it", async () => {
    const { sql } = fakeSql([[statusUpdate, () => []]]);
    const { admin } = fakeAdmin();
    expect(await processJob(deps(sql, admin, fakeObjects().objects), job())).toBe("lost");
  });
});

describe("processJob: drops", () => {
  it("drops a deleted file's table and object", async () => {
    const { sql, updates } = fakeSql();
    const { admin, statements } = fakeAdmin({ tables: ["sales_2026"] });
    const { objects, deleted } = fakeObjects();
    const result = await processJob(
      deps(sql, admin, objects),
      job({ status: "dropping", tableName: "sales_2026" }),
    );
    expect(result).toBe("dropped");
    expect(statements).toEqual([`DROP TABLE IF EXISTS \`${DB}\`.\`sales_2026\` SYNC`]);
    expect(deleted).toEqual([job().objectKey]);
    expect(updates(/SET status = 'dropped'/)).toHaveLength(1);
  });

  it("drops a file that never got a table", async () => {
    const { sql } = fakeSql();
    const { admin, statements } = fakeAdmin();
    await processJob(deps(sql, admin, fakeObjects().objects), job({ status: "dropping" }));
    expect(statements).toEqual([]);
  });

  it("drops a project's database, reader and objects, then every row", async () => {
    const { sql, updates } = fakeSql([
      [/SELECT object_key/, () => [{ objectKey: "uploads/a.csv" }]],
    ]);
    const { admin, statements } = fakeAdmin();
    const { objects, deleted } = fakeObjects();
    const result = await processJob(
      deps(sql, admin, objects),
      job({ kind: "drop_project", status: "dropping", filename: null, objectKey: null }),
    );
    expect(result).toBe("dropped");
    expect(statements).toEqual([
      `DROP DATABASE IF EXISTS \`${DB}\` SYNC`,
      `DROP USER IF EXISTS \`${DB}\``,
    ]);
    expect(deleted).toEqual(["uploads/a.csv"]);
    const all = updates(/WHERE project_id = \$1 AND status <> 'dropped'/)[0]!;
    expect(all.values).toEqual([PROJECT, "job-1", "worker-1"]);
  });

  it("waits while another worker is loading the project", async () => {
    const { sql, updates } = fakeSql([
      [/status = 'loading' AND lease_expires_at > now\(\)/, () => [{ id: "x" }]],
    ]);
    const { admin, statements } = fakeAdmin();
    const result = await processJob(
      deps(sql, admin, fakeObjects().objects),
      job({ kind: "drop_project", status: "dropping" }),
    );
    expect(result).toBe("retry");
    expect(statements).toEqual([]);
    expect(updates(/next_attempt_at/)[0]!.values).toEqual(["job-1", "worker-1", 5000]);
  });

  it("keeps a failed drop in `dropping` for the next attempt", async () => {
    const { sql, updates } = fakeSql();
    const { admin } = fakeAdmin({ fail: () => new ClickHouseError(210, 500, "Network") });
    expect(
      await processJob(
        deps(sql, admin, fakeObjects().objects),
        job({ status: "dropping", tableName: "t", attempts: 20 }),
      ),
    ).toBe("retry");
    expect(updates(/next_attempt_at/)[0]!.text).toMatch(/ELSE status END/);
  });
});

describe("startIngestLoop", () => {
  const loopOptions = {
    pollIntervalMs: 5,
    heartbeatIntervalMs: 60_000,
    capacityIntervalMs: 60_000,
  };

  it("exits on its own once idle, leaving the store asleep when it did nothing", async () => {
    const { sql } = fakeSql([[/UPDATE csv_upload/, () => []]]);
    const { admin } = fakeAdmin();
    let checked = 0;
    const worker = startIngestLoop(deps(sql, admin, fakeObjects().objects), {
      ...loopOptions,
      concurrency: 2,
      capacityCheck: async () => {
        checked += 1;
      },
      exitWhenIdleMs: 20,
    });
    await worker.done;
    expect(checked).toBe(0);
    expect(worker.lastLeaseFailed).toBe(false);
  });

  it("checks capacity once at the end of a run that did work", async () => {
    let leased = false;
    const { sql } = fakeSql([
      [
        /UPDATE csv_upload\s+SET status = CASE/,
        () => (leased ? [] : ((leased = true), [job({ kind: "drop_upload", status: "dropping" })])),
      ],
    ]);
    const { admin } = fakeAdmin();
    let checked = 0;
    const worker = startIngestLoop(deps(sql, admin, fakeObjects().objects), {
      ...loopOptions,
      concurrency: 1,
      capacityCheck: async () => {
        checked += 1;
      },
      exitWhenIdleMs: 20,
    });
    await worker.done;
    expect(worker.counts.dropped).toBe(1);
    expect(checked).toBe(1);
  });

  it("stays up for a retry coming due soon", async () => {
    let asked = 0;
    const { sql } = fakeSql([
      [/UPDATE csv_upload/, () => []],
      // Due in a second the first two times, then nothing is waiting.
      [/SELECT \(EXTRACT\(EPOCH FROM min\(/, () => [{ ms: ++asked <= 2 ? 1_000 : null }]],
    ]);
    const { admin } = fakeAdmin();
    const worker = startIngestLoop(deps(sql, admin, fakeObjects().objects), {
      ...loopOptions,
      concurrency: 1,
      exitWhenIdleMs: 10,
    });
    await worker.done;
    expect(asked).toBe(3);
  });

  it("doesn't take a failing database for an empty queue, and stops at its runtime limit", async () => {
    const { sql } = fakeSql([
      [
        /UPDATE csv_upload/,
        () => {
          throw new Error("connection refused");
        },
      ],
    ]);
    const { admin } = fakeAdmin();
    const started = Date.now();
    const worker = startIngestLoop(deps(sql, admin, fakeObjects().objects), {
      ...loopOptions,
      concurrency: 1,
      exitWhenIdleMs: 10,
      maxRuntimeMs: 60,
    });
    await worker.done;
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);
    expect(worker.lastLeaseFailed).toBe(true);
  });

  it("keeps running without an idle limit until stopped", async () => {
    const { sql } = fakeSql([[/UPDATE csv_upload/, () => []]]);
    const { admin } = fakeAdmin();
    const worker = startIngestLoop(deps(sql, admin, fakeObjects().objects), {
      ...loopOptions,
      concurrency: 1,
    });
    const settled = await Promise.race([
      worker.done.then(() => "done"),
      new Promise((resolve) => setTimeout(() => resolve("running"), 50)),
    ]);
    expect(settled).toBe("running");
    await worker.stop();
  });
});

describe("backoffMs", () => {
  it("doubles from 15 s up to 15 min", () => {
    const mid = () => 0.5;
    expect(backoffMs(1, mid)).toBe(15_000);
    expect(backoffMs(2, mid)).toBe(30_000);
    expect(backoffMs(20, mid)).toBe(900_000);
  });
});
