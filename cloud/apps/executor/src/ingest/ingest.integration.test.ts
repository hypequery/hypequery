import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  newUploadReaderPassword,
  uploadDatabaseName,
  uploadReaderPasswordHash,
} from "@hypequery/onboard-engine/upload-store";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStoreAdmin, type StoreAdmin } from "./clickhouse-admin.js";
import { ingestConfiguration, type IngestConfiguration } from "./configuration.js";
import type { IngestSql } from "./jobs.js";
import { createUploadObjects, uploadSource, type UploadObjects } from "./s3.js";
import { processJob, type WorkerDependencies } from "./worker.js";
import { leaseNextJob } from "./jobs.js";

/**
 * Against the local stack (`pnpm upload-store:up`, docs/csv-uploads-local-dev.md):
 *
 *   UPLOAD_STORE_INTEGRATION=1 pnpm --filter @hypequery-app/executor exec \
 *     node --env-file=.env.ingest node_modules/vitest/vitest.mjs run src/ingest/ingest.integration.test.ts
 *
 * Add UPLOAD_STORE_INTEGRATION_LARGE=1 for the ~100 MB load. The test inserts
 * rows with INGEST_DATABASE_URL, which locally is an owner; the production
 * ingest role can't INSERT.
 */
const enabled = process.env.UPLOAD_STORE_INTEGRATION === "1";
const large = process.env.UPLOAD_STORE_INTEGRATION_LARGE === "1";
const STORE = process.env.UPLOAD_STORE_INTEGRATION_STORE ?? "local";

describe.skipIf(!enabled)("ingest worker against the local upload store", () => {
  let configuration: IngestConfiguration;
  let pool: Pool;
  let sql: IngestSql;
  let admin: StoreAdmin;
  let objects: UploadObjects;
  let s3: S3Client;
  let bucket: string;
  let deps: WorkerDependencies;
  const projects: string[] = [];

  beforeAll(async () => {
    configuration = ingestConfiguration(process.env);
    // Runs against MinIO locally (docs/csv-uploads-local-dev.md).
    const storage = configuration.storage;
    if (storage.provider !== "s3") throw new Error("The integration test runs against MinIO.");
    bucket = storage.bucket;
    pool = new Pool({ connectionString: configuration.databaseUrl, max: 4 });
    sql = {
      async query<T>(text: string, values: readonly unknown[] = []) {
        const result = await pool.query(text, [...values]);
        return { rows: result.rows as T[], rowCount: result.rowCount };
      },
    };
    admin = createStoreAdmin(configuration.stores.get(STORE)!);
    objects = createUploadObjects(storage);
    s3 = new S3Client({
      region: storage.region,
      endpoint: storage.endpoint!,
      forcePathStyle: true,
      credentials: storage.credentials!,
    });
    deps = {
      sql,
      admin: () => admin,
      objects,
      source: (key) => uploadSource(storage, key),
      owner: `integration-${process.pid}`,
      leaseMs: 300_000,
      maxAttempts: 5,
      log: () => undefined,
      backoff: () => 0,
    };
  });

  afterAll(async () => {
    for (const projectId of projects) {
      const database = uploadDatabaseName(projectId);
      await admin.command(`DROP DATABASE IF EXISTS ${database} SYNC`).catch(() => undefined);
      await admin.command(`DROP USER IF EXISTS ${database}`).catch(() => undefined);
      await sql.query(`DELETE FROM csv_upload WHERE project_id = $1`, [projectId]);
    }
    await pool?.end();
  });

  function newProject() {
    const projectId = randomUUID();
    projects.push(projectId);
    const password = newUploadReaderPassword();
    return { projectId, password, hash: uploadReaderPasswordHash(password) };
  }

  async function enqueue(
    project: ReturnType<typeof newProject>,
    filename: string,
    body: Buffer | string,
    into?: { mode: "append" | "replace"; target: string; table: string },
  ) {
    const id = randomUUID();
    const objectKey = `uploads/${project.projectId}/${id}.csv`;
    await s3.send(new PutObjectCommand({ Bucket: bucket, Key: objectKey, Body: body }));
    await sql.query(
      `INSERT INTO csv_upload (id, organization_id, project_id, store_id, kind, status, filename,
         format, size_bytes, object_key, reader_password_sha256, reader_password_salt,
         mode, target_upload_id)
       VALUES ($1, 'org-integration', $2, $3, $11, 'queued', $4, 'CSV', $5, $6, $7, $8,
         $9, $10)`,
      [
        id,
        project.projectId,
        STORE,
        filename,
        Buffer.byteLength(body),
        objectKey,
        project.hash.sha256,
        project.hash.salt,
        into?.mode ?? "new",
        into?.target ?? null,
        // As the web tier writes it: its own kind, and no table name (`table`
        // only says which table the caller means to read afterwards).
        into ? "load_into" : "load",
      ],
    );
    return { id, objectKey };
  }

  /** Leases and runs jobs until `id` leaves its working state. */
  async function runUntilSettled(id: string) {
    for (let i = 0; i < 50; i += 1) {
      const { rows } = await sql.query<{ status: string }>(
        `SELECT status FROM csv_upload WHERE id = $1`,
        [id],
      );
      const status = rows[0]?.status;
      if (status && !["queued", "loading", "dropping"].includes(status)) return row(id);
      const job = await leaseNextJob(sql, deps.owner, deps.leaseMs);
      if (job) await processJob(deps, job);
    }
    throw new Error("Job didn't settle.");
  }

  async function row(id: string) {
    const { rows } = await sql.query<Record<string, unknown>>(
      `SELECT status, table_name, row_count, object_key, error_code, columns
         FROM csv_upload WHERE id = $1`,
      [id],
    );
    return rows[0]!;
  }

  function reader(project: ReturnType<typeof newProject>) {
    const database = uploadDatabaseName(project.projectId);
    return createStoreAdmin({
      url: configuration.stores.get(STORE)!.url,
      username: database,
      password: project.password,
    });
  }

  describe("appending and replacing", () => {
    const ORDERS =
      "order_id,Customer,zip,Ordered On\n1,Ada,00123,2026-01-05\n2,Grace,02139,2026-01-06\n";

    async function orders() {
      const project = newProject();
      const base = await enqueue(project, "Orders.csv", ORDERS);
      expect(await runUntilSettled(base.id)).toMatchObject({
        status: "loaded",
        table_name: "orders",
      });
      const database = uploadDatabaseName(project.projectId);
      const read = (sql: string) => reader(project).rows(sql.replaceAll("DB", database));
      return { project, base, database, read };
    }

    async function tables(database: string) {
      return (
        await admin.rows<[string]>(
          `SELECT name FROM system.tables WHERE database = '${database}' ORDER BY name`,
        )
      ).map(([name]) => name);
    }

    it("appends a file with the same columns in another order", async () => {
      const { project, base, database, read } = await orders();
      const march = await enqueue(
        project,
        "orders march.csv",
        "Ordered On,zip,Customer,order_id\n2026-03-01,10001,Lin,3\n2026-03-02,00501,Ken,4\n",
        { mode: "append", target: base.id, table: "orders" },
      );
      const loaded = await runUntilSettled(march.id);
      // Only the upload that owns the table names it.
      expect(loaded).toMatchObject({ status: "loaded", table_name: null, object_key: null });
      expect(Number(loaded.row_count)).toBe(2);
      expect(Number((await row(base.id)).row_count)).toBe(4);

      // The reader still reads the swapped-in table, with zeros kept as text.
      expect(
        await read(`SELECT order_id, customer, zip, ordered_on FROM DB.orders ORDER BY order_id`),
      ).toEqual([
        ["1", "Ada", "00123", "2026-01-05"],
        ["2", "Grace", "02139", "2026-01-06"],
        ["3", "Lin", "10001", "2026-03-01"],
        ["4", "Ken", "00501", "2026-03-02"],
      ]);
      expect(await tables(database)).toEqual(["orders"]);
      const { rows: lock } = await sql.query<{ owner: string | null }>(
        `SELECT table_lock_owner AS owner FROM csv_upload WHERE id = $1`,
        [base.id],
      );
      expect(lock[0]!.owner).toBeNull();
    });

    it("replaces the rows, and leaves the table alone when columns differ", async () => {
      const { project, base, database, read } = await orders();
      const replaced = await enqueue(
        project,
        "orders fixed.csv",
        "order_id,Customer,zip,Ordered On\n9,Zoe,90210,2026-04-01\n",
        { mode: "replace", target: base.id, table: "orders" },
      );
      expect(await runUntilSettled(replaced.id)).toMatchObject({ status: "loaded" });
      expect(await read(`SELECT order_id, customer FROM DB.orders`)).toEqual([["9", "Zoe"]]);
      expect(Number((await row(base.id)).row_count)).toBe(1);

      const wrong = await enqueue(project, "orders extra.csv", "order_id,Customer,Total\n1,a,2\n", {
        mode: "append",
        target: base.id,
        table: "orders",
      });
      expect(await runUntilSettled(wrong.id)).toMatchObject({
        status: "failed",
        error_code: "structure-mismatch",
      });
      expect(await read(`SELECT count() FROM DB.orders`)).toEqual([["1"]]);
      expect(await tables(database)).toEqual(["orders"]);
    });

    it("runs two appends to one table one after the other, losing no rows", async () => {
      const { project, base, read } = await orders();
      const into = { mode: "append" as const, target: base.id, table: "orders" };
      const a = await enqueue(
        project,
        "a.csv",
        "order_id,Customer,zip,Ordered On\n10,A,1,2026-05-01\n",
        into,
      );
      const b = await enqueue(
        project,
        "b.csv",
        "order_id,Customer,zip,Ordered On\n11,B,2,2026-05-02\n",
        into,
      );
      const first = await leaseNextJob(sql, deps.owner, deps.leaseMs);
      const second = await leaseNextJob(sql, deps.owner, deps.leaseMs);
      const results = await Promise.all([processJob(deps, first!), processJob(deps, second!)]);
      expect(results.sort()).toEqual(["busy", "loaded"]);
      // The waiting one runs now rather than after its back-off.
      await sql.query(`UPDATE csv_upload SET next_attempt_at = now() WHERE id = ANY($1)`, [
        [a.id, b.id],
      ]);
      expect(await runUntilSettled(a.id)).toMatchObject({ status: "loaded" });
      expect(await runUntilSettled(b.id)).toMatchObject({ status: "loaded" });
      expect(await read(`SELECT count() FROM DB.orders`)).toEqual([["4"]]);
      expect(Number((await row(base.id)).row_count)).toBe(4);
    });
  });

  it("loads a file, deletes the object, and isolates readers", async () => {
    const a = newProject();
    const b = newProject();
    const csv = 'id,Name,amount,zip\n1,Ada,10.5,00123\n2,Grace,,02139\n3,"Lin, M",7,10001\n';
    const upload = await enqueue(a, "Customers List.csv", csv);
    const loaded = await runUntilSettled(upload.id);
    expect(loaded).toMatchObject({
      status: "loaded",
      table_name: "customers_list",
      object_key: null,
    });
    expect(Number(loaded.row_count)).toBe(3);
    expect(loaded.columns).toContainEqual(
      expect.objectContaining({ name: "zip", asText: true, textReason: "leading-zero" }),
    );
    expect(await objects.exists(upload.objectKey)).toBe(false);

    const database = uploadDatabaseName(a.projectId);
    // The reader logs in with the plaintext: SHA256(password || salt) matches.
    const readerA = reader(a);
    expect(
      await readerA.rows(`SELECT name, zip FROM ${database}.customers_list ORDER BY id`),
    ).toEqual([
      ["Ada", "00123"],
      ["Grace", "02139"],
      ["Lin, M", "10001"],
    ]);
    await expect(
      readerA.command(`INSERT INTO ${database}.customers_list (id) VALUES (9)`),
    ).rejects.toThrow();
    await expect(
      readerA.command(`CREATE TABLE ${database}.x (a UInt8) ENGINE = Memory`),
    ).rejects.toThrow();
    // Other users' queries stay hidden: the row policy in 01-reader-profile.sql
    // (or a missing grant) leaves a reader no rows, or no access, in either table.
    await admin.command(`SYSTEM FLUSH LOGS`).catch(() => undefined);
    for (const table of ["system.query_log", "system.processes"]) {
      const visible = await readerA
        .rows<[string | number]>(`SELECT count() FROM ${table}`)
        .then(([row]) => Number(row?.[0] ?? 0))
        .catch(() => 0);
      expect(visible, table).toBe(0);
    }

    // Project B's reader can't read project A's table.
    const b2 = await enqueue(b, "other.csv", "x\n1\n");
    expect(await runUntilSettled(b2.id)).toMatchObject({ status: "loaded" });
    await expect(reader(b).rows(`SELECT * FROM ${database}.customers_list`)).rejects.toThrow();

    // A second file with the same name gets its own table.
    const again = await enqueue(a, "customers list.csv", "id\n1\n");
    expect(await runUntilSettled(again.id)).toMatchObject({ table_name: "customers_list_2" });

    // Deleting a file drops its table.
    await sql.query(`UPDATE csv_upload SET status = 'dropping' WHERE id = $1`, [again.id]);
    expect(await runUntilSettled(again.id)).toMatchObject({ status: "dropped" });
    expect(
      await admin.rows(
        `SELECT name FROM system.tables WHERE database = '${database}' ORDER BY name`,
      ),
    ).toEqual([["customers_list"]]);

    // Deleting the project drops the database and the reader.
    const dropId = randomUUID();
    await sql.query(
      `INSERT INTO csv_upload (id, organization_id, project_id, store_id, kind, status)
       VALUES ($1, 'org-integration', $2, $3, 'drop_project', 'dropping')`,
      [dropId, a.projectId, STORE],
    );
    expect(await runUntilSettled(dropId)).toMatchObject({ status: "dropped" });
    expect(await row(upload.id)).toMatchObject({ status: "dropped" });
    expect(
      await admin.rows(`SELECT name FROM system.databases WHERE name = '${database}'`),
    ).toEqual([]);
    expect(await admin.rows(`SELECT name FROM system.users WHERE name = '${database}'`)).toEqual(
      [],
    );
  }, 60_000);

  it("fails a value that doesn't fit, keeps the object, and loads it as text", async () => {
    const project = newProject();
    // Inferred from the first rows as integers; a later value isn't one.
    const rows = Array.from({ length: 30_000 }, (_, i) => `${i},${i}`).join("\n");
    const upload = await enqueue(project, "late.csv", `a,b\n${rows}\n30000,oops\n`);
    const failed = await runUntilSettled(upload.id);
    expect(failed).toMatchObject({ status: "failed", error_code: "value-mismatch" });
    expect(await objects.exists(upload.objectKey)).toBe(true);
    expect(
      await admin.rows(
        `SELECT name FROM system.tables WHERE database = '${uploadDatabaseName(project.projectId)}'`,
      ),
    ).toEqual([]);

    await sql.query(
      `UPDATE csv_upload SET status = 'queued', as_text = true, attempts = 0 WHERE id = $1`,
      [upload.id],
    );
    const loaded = await runUntilSettled(upload.id);
    expect(loaded).toMatchObject({ status: "loaded" });
    expect(Number(loaded.row_count)).toBe(30_001);
  }, 60_000);

  it.skipIf(!large)(
    "loads a ~100 MB file",
    async () => {
      const project = newProject();
      const dir = await mkdtemp(join(tmpdir(), "hq-ingest-"));
      const file = join(dir, "big.csv");
      const out = createWriteStream(file);
      out.write("id,created_at,customer,amount,country,note\n");
      let i = 0;
      for (; ; i += 1) {
        const line = `${i},2026-0${(i % 9) + 1}-1${i % 10} 12:34:56,customer_${i % 50_000},${(i % 100_000) / 100},${["GB", "US", "DE", "FR"][i % 4]},"note, number ${i}"\n`;
        if (!out.write(line)) await new Promise((resolve) => out.once("drain", resolve));
        if (i % 10_000 === 0 && out.bytesWritten > 100 * 1024 * 1024) break;
      }
      await new Promise((resolve) => out.end(resolve));
      const size = (await stat(file)).size;
      const upload = await enqueue(project, "big.csv", await readFile(file));
      await rm(dir, { recursive: true, force: true });
      const started = Date.now();
      const loaded = await runUntilSettled(upload.id);
      const seconds = (Date.now() - started) / 1000;
      console.info(
        `100 MB load: ${(size / 1024 ** 2).toFixed(1)} MB, ${loaded.row_count} rows in ${seconds.toFixed(1)} s`,
      );
      expect(loaded).toMatchObject({ status: "loaded" });
      expect(Number(loaded.row_count)).toBe(i + 1);
    },
    600_000,
  );
});
