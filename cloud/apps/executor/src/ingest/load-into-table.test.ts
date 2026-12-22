import { describe, expect, it } from "vitest";
import { uploadReaderPasswordHash } from "@hypequery/onboard-engine/upload-store";
import { ClickHouseError, type StoreAdmin } from "./clickhouse-admin.js";
import { dropUpload } from "./drop.js";
import type { IngestSql, UploadColumnSummary, UploadJob } from "./jobs.js";
import { stagingMarker, stagingTableName } from "./load.js";
import type { UploadObjects } from "./s3.js";
import { processJob, type WorkerDependencies } from "./worker.js";

const PROJECT = "018f2c6e-7b1a-7d90-8123-456789abcdef";
const JOB = "7d1f0c3a-2b4e-4c5d-8e9f-0a1b2c3d4e5f";
const TARGET = "11111111-2222-4333-8444-555555555555";
const STAGING = stagingTableName(JOB);
const HASH = uploadReaderPasswordHash("secret", "0123456789abcdef0123456789abcdef");

const COLUMNS: UploadColumnSummary[] = [
  { name: "order_id", source: "Order ID", type: "Nullable(Int64)", asText: false },
  { name: "customer", source: "Customer", type: "Nullable(String)", asText: false },
];

function job(overrides: Partial<UploadJob> = {}): UploadJob {
  return {
    id: JOB,
    organizationId: "org-1",
    projectId: PROJECT,
    storeId: "local",
    kind: "load_into",
    mode: "append",
    targetUploadId: TARGET,
    status: "loading",
    filename: "orders march.csv",
    format: "CSV",
    objectKey: `uploads/${PROJECT}/${JOB}.csv`,
    asText: false,
    // An append or replace never holds a table name: its target's row does.
    tableName: null,
    columns: null,
    readerPasswordSha256: HASH.sha256,
    readerPasswordSalt: HASH.salt,
    attempts: 1,
    ...overrides,
  };
}

/** Postgres: the target row's lock, and every statement recorded. */
function fakeSql(lock: "free" | "busy" | "missing" = "free") {
  const calls: { text: string; values: readonly unknown[] }[] = [];
  const sql: IngestSql = {
    async query<T>(text: string, values: readonly unknown[] = []) {
      calls.push({ text, values });
      if (/SET table_lock_owner = \$2/.test(text)) {
        return {
          rows: (lock === "free" ? [{ tableName: "orders", columns: COLUMNS }] : []) as T[],
        };
      }
      if (/^\s*SELECT id FROM csv_upload\s+WHERE id = \$1 AND project_id = \$2/.test(text)) {
        return { rows: (lock === "busy" ? [{ id: TARGET }] : []) as T[] };
      }
      if (/LOCK_HELD|o\.id = t\.table_lock_owner/.test(text) && /^\s*SELECT/.test(text)) {
        return { rows: (lock === "busy" ? [{ id: TARGET }] : []) as T[] };
      }
      if (/^\s*(UPDATE|WITH)/.test(text)) return { rows: [{ id: JOB }] as T[] };
      return { rows: [] as T[] };
    },
  };
  const matching = (pattern: RegExp) => calls.filter((call) => pattern.test(call.text));
  return { sql, calls, matching };
}

/** ClickHouse, as tables with a row count and a comment. */
function fakeStore(
  options: {
    targetRows?: number;
    targetComment?: string;
    fileRows?: number;
    /** Rows the file's INSERT really adds, when it differs from the file's count. */
    insertedRows?: number;
    fail?: (sql: string) => Error | undefined;
  } = {},
) {
  const statements: string[] = [];
  const tables = new Map<string, { rows: number; comment: string }>([
    ["orders", { rows: options.targetRows ?? 5, comment: options.targetComment ?? "" }],
  ]);
  const fileRows = options.fileRows ?? 3;
  const name = (ref: string) => /`(\w+)`$/.exec(ref.trim())?.[1] ?? ref;
  const admin: StoreAdmin = {
    async command(sql) {
      statements.push(sql);
      const error = options.fail?.(sql);
      if (error) throw error;
      let match = /^DROP TABLE IF EXISTS (\S+) SYNC$/.exec(sql);
      if (match) return void tables.delete(name(match[1]!));
      match =
        /^CREATE TABLE (\S+) \(.*\) ENGINE = MergeTree ORDER BY tuple\(\)(?: COMMENT '(.*)')?$/.exec(
          sql,
        );
      if (match) {
        const table = name(match[1]!);
        if (tables.has(table)) throw new ClickHouseError(57, 500, "exists");
        return void tables.set(table, { rows: 0, comment: match[2] ?? "" });
      }
      match = /^INSERT INTO (\S+) \(.*\) SELECT .* FROM (`\w+`\.`\w+`)$/.exec(sql);
      if (match) {
        tables.get(name(match[1]!))!.rows += tables.get(name(match[2]!))!.rows;
        return;
      }
      match = /^INSERT INTO (\S+) \(.*\) SELECT .* FROM s3\(/.exec(sql);
      if (match) {
        tables.get(name(match[1]!))!.rows += options.insertedRows ?? fileRows;
        return;
      }
      match = /^EXCHANGE TABLES (\S+) AND (\S+)$/.exec(sql);
      if (match) {
        const [a, b] = [name(match[1]!), name(match[2]!)];
        const left = tables.get(a)!;
        tables.set(a, tables.get(b)!);
        tables.set(b, left);
      }
    },
    async rows<T extends readonly unknown[]>(sql: string) {
      statements.push(sql);
      const error = options.fail?.(sql);
      if (error) throw error;
      if (sql.startsWith("DESC ")) {
        return [
          ["c1", "Nullable(Int64)"],
          ["c2", "Nullable(String)"],
        ] as unknown as T[];
      }
      if (/^SELECT c\d/.test(sql)) return [] as unknown as T[];
      const comment = /^SELECT comment FROM system\.tables .* name = '(\w+)'/.exec(sql);
      if (comment) {
        const table = tables.get(comment[1]!);
        return (table ? [[table.comment]] : []) as unknown as T[];
      }
      if (/^SELECT count\(\) FROM s3\(/.test(sql)) return [[String(fileRows)]] as unknown as T[];
      const counted = /^SELECT count\(\) FROM (`\w+`\.`\w+`)$/.exec(sql);
      if (counted) return [[String(tables.get(name(counted[1]!))?.rows ?? 0)]] as unknown as T[];
      return [] as unknown as T[];
    },
    async objects() {
      return [];
    },
  };
  return { admin, statements, tables };
}

function fakeObjects(present = true, header = "Customer,Order ID\na,1\n") {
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

function deps(sql: IngestSql, admin: StoreAdmin, objects: UploadObjects): WorkerDependencies {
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
    log: () => undefined,
  };
}

function loadedValues(matching: ReturnType<typeof fakeSql>["matching"]) {
  return matching(/SET status = 'loaded'/)[0]?.values;
}

describe("append", () => {
  it("swaps in the table's rows plus the file's, and marks the swap", async () => {
    const { sql, matching } = fakeSql();
    const { admin, statements, tables } = fakeStore({ targetRows: 5, fileRows: 3 });
    const { objects, deleted } = fakeObjects();

    expect(await processJob(deps(sql, admin, objects), job())).toBe("loaded");

    expect(tables.get("orders")).toEqual({ rows: 8, comment: stagingMarker(JOB) });
    expect(tables.has(STAGING)).toBe(false);
    expect(deleted).toEqual([job().objectKey]);
    // This file's rows on its row; the table's total on the target's.
    expect(loadedValues(matching)).toEqual([JOB, "worker-1", 3, 8]);
    // The file is read by name into the table's column order.
    const insert = statements.find((s) => s.startsWith(`INSERT INTO`) && s.includes("s3("));
    expect(insert).toContain("(`order_id`, `customer`) SELECT c2, c1");
    expect(statements).toContain(
      `EXCHANGE TABLES \`up_018f2c6e7b1a7d908123456789abcdef\`.\`orders\` AND \`up_018f2c6e7b1a7d908123456789abcdef\`.\`${STAGING}\``,
    );
  });

  it("after the swap, a retry only cleans up and never appends twice", async () => {
    const { sql, matching } = fakeSql();
    const { admin, statements, tables } = fakeStore({
      targetRows: 8,
      targetComment: stagingMarker(JOB),
      fileRows: 3,
    });
    const { objects, deleted } = fakeObjects();

    expect(await processJob(deps(sql, admin, objects), job({ attempts: 2 }))).toBe("loaded");

    expect(tables.get("orders")!.rows).toBe(8);
    expect(statements.some((s) => s.startsWith("INSERT"))).toBe(false);
    expect(statements.some((s) => s.startsWith("EXCHANGE"))).toBe(false);
    expect(deleted).toEqual([job().objectKey]);
    expect(loadedValues(matching)).toEqual([JOB, "worker-1", 3, 8]);
  });

  it("leaves the table as it was when not every row loads", async () => {
    const { sql, matching } = fakeSql();
    const { admin, statements, tables } = fakeStore({
      targetRows: 5,
      fileRows: 3,
      insertedRows: 2,
    });
    const { objects, deleted } = fakeObjects();

    expect(await processJob(deps(sql, admin, objects), job())).toBe("failed");

    expect(tables.get("orders")).toEqual({ rows: 5, comment: "" });
    expect(tables.has(STAGING)).toBe(false);
    expect(statements.some((s) => s.startsWith("EXCHANGE"))).toBe(false);
    expect(deleted).toEqual([]);
    expect(matching(/SET status = 'failed'/)[0]!.values).toContain("row-count-mismatch");
    // Failed is final: the lock goes.
    expect(matching(/SET table_lock_owner = NULL WHERE id = \$1/)).toHaveLength(1);
  });

  it("refuses a file whose columns differ before touching the table", async () => {
    const { sql, matching } = fakeSql();
    const { admin, statements, tables } = fakeStore();
    const { objects } = fakeObjects(true, "Order ID,Total\n1,9.5\n");

    expect(await processJob(deps(sql, admin, objects), job())).toBe("failed");

    const failed = matching(/SET status = 'failed'/)[0]!.values;
    expect(failed).toContain("structure-mismatch");
    expect(String(failed[3])).toMatch(/has no "customer" and it adds "total"/);
    expect(statements.some((s) => s.startsWith("CREATE TABLE"))).toBe(false);
    expect(tables.get("orders")!.rows).toBe(5);
  });

  it("a value that doesn't fit says so without offering text", async () => {
    const { sql, matching } = fakeSql();
    const { admin, tables } = fakeStore({
      fail: (s) =>
        s.startsWith("INSERT") && s.includes("s3(")
          ? new ClickHouseError(72, 500, "bad")
          : undefined,
    });
    const { objects } = fakeObjects();

    expect(await processJob(deps(sql, admin, objects), job())).toBe("failed");

    const failed = matching(/SET status = 'failed'/)[0]!.values;
    expect(failed).toContain("value-mismatch");
    expect(String(failed[3])).toMatch(/in table orders/);
    expect(tables.has(STAGING)).toBe(false);
  });

  it("waits while another job rewrites the table", async () => {
    const { sql, matching } = fakeSql("busy");
    const { admin, statements } = fakeStore();
    const { objects } = fakeObjects();

    expect(await processJob(deps(sql, admin, objects), job())).toBe("busy");

    expect(statements).toEqual([]);
    expect(matching(/next_attempt_at = now\(\)/)).toHaveLength(1);
    // The wait gives back the attempt the lease counted: three files appended
    // to one table take turns, and the last would otherwise run out of them.
    expect(matching(/next_attempt_at = now\(\)/)[0]!.text).toMatch(
      /attempts = GREATEST\(attempts - 1, 0\)/,
    );
  });

  it("is loaded, not failed, when it runs out of attempts after its swap went through", async () => {
    const { sql, matching } = fakeSql();
    // The table already carries this job's marker: the swap committed, and a
    // later step (dropping staging, deleting the object, recording it) failed.
    const { admin } = fakeStore({ targetRows: 8, targetComment: stagingMarker(JOB) });
    const { objects } = fakeObjects();

    expect(await processJob(deps(sql, admin, objects), job({ attempts: 99 }))).toBe("loaded");
    expect(matching(/SET status = 'failed'/)).toEqual([]);
  });

  it("drops its staging copy when it gives up, and frees the table", async () => {
    const { sql, matching } = fakeSql();
    const { admin, statements, tables } = fakeStore();
    tables.set(STAGING, { rows: 5, comment: stagingMarker(JOB) });
    const { objects } = fakeObjects();

    expect(await processJob(deps(sql, admin, objects), job({ attempts: 99 }))).toBe("failed");
    expect(tables.has(STAGING)).toBe(false);
    expect(tables.get("orders")).toEqual({ rows: 5, comment: "" });
    expect(statements.some((statement) => statement.startsWith("EXCHANGE"))).toBe(false);
    expect(matching(/SET status = 'failed'/)[0]!.values).toContain("load-failed");
    expect(matching(/SET table_lock_owner = NULL/)).toHaveLength(1);
  });

  it("keeps the table locked when it couldn't record the failure: another worker has the job", async () => {
    // The target is gone, which fails the job for good.
    const base = fakeSql("missing");
    const sql: IngestSql = {
      query: async <T>(text: string, values: readonly unknown[] = []) =>
        /SET status = 'failed'/.test(text)
          ? (base.calls.push({ text, values }), { rows: [] as T[] })
          : base.sql.query<T>(text, values),
    };
    const { admin } = fakeStore();
    const { objects } = fakeObjects();

    expect(await processJob(deps(sql, admin, objects), job())).toBe("failed");
    expect(base.matching(/SET status = 'failed'/)).toHaveLength(1);
    expect(base.matching(/SET table_lock_owner = NULL/)).toEqual([]);
  });

  it("fails when the table it was adding to is gone", async () => {
    const { sql, matching } = fakeSql("missing");
    const { admin } = fakeStore();
    const { objects } = fakeObjects();

    expect(await processJob(deps(sql, admin, objects), job())).toBe("failed");
    expect(matching(/SET status = 'failed'/)[0]!.values).toContain("target-missing");
  });

  it("drops the copy an earlier attempt made when the table it was adding to is gone", async () => {
    // Attempt one copied the target in, then hit a transient error; the target
    // was deleted before the retry, so nothing else would drop this copy.
    const { sql } = fakeSql("missing");
    const { admin, tables } = fakeStore();
    tables.set(STAGING, { rows: 5, comment: stagingMarker(JOB) });
    const { objects } = fakeObjects();

    expect(await processJob(deps(sql, admin, objects), job())).toBe("failed");
    expect(tables.has(STAGING)).toBe(false);
  });
});

describe("replace", () => {
  it("swaps in only the file's rows", async () => {
    const { sql, matching } = fakeSql();
    const { admin, statements, tables } = fakeStore({ targetRows: 5, fileRows: 3 });
    const { objects } = fakeObjects();

    expect(await processJob(deps(sql, admin, objects), job({ mode: "replace" }))).toBe("loaded");

    expect(tables.get("orders")!.rows).toBe(3);
    expect(statements.some((s) => /^INSERT INTO .* FROM `/.test(s))).toBe(false);
    expect(loadedValues(matching)).toEqual([JOB, "worker-1", 3, 3]);
  });
});

describe("dropUpload", () => {
  it("an append's delete drops its staging table, never the target", async () => {
    const { sql } = fakeSql();
    const { admin, statements, tables } = fakeStore();
    const { objects, deleted } = fakeObjects();

    const outcome = await dropUpload(
      { sql, admin, objects, owner: "worker-1" },
      job({ status: "dropping" }),
    );

    expect(outcome).toEqual({ kind: "dropped" });
    expect(tables.has("orders")).toBe(true);
    expect(statements).toEqual([
      `DROP TABLE IF EXISTS \`up_018f2c6e7b1a7d908123456789abcdef\`.\`${STAGING}\` SYNC`,
    ]);
    expect(deleted).toEqual([job().objectKey]);
  });

  it("a table's own delete waits while an append rewrites it", async () => {
    const { sql } = fakeSql("busy");
    const { admin, tables } = fakeStore();
    const { objects } = fakeObjects();

    const outcome = await dropUpload(
      { sql, admin, objects, owner: "worker-1" },
      job({ id: TARGET, mode: "new", targetUploadId: null, status: "dropping" }),
    );

    expect(outcome).toEqual({ kind: "wait" });
    expect(tables.has("orders")).toBe(true);
  });
});
