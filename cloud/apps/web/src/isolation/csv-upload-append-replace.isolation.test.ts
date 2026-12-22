import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/db";
import { csvUploads, uploadStores } from "@/db/schema";
import {
  getProjectUpload,
  getUploadTarget,
  listProjectUploads,
  pendingIntoTarget,
  projectUploadUsage,
} from "@/lib/uploads/store";

/**
 * Append and replace against a real Postgres: an append or replace row beside an ingest
 * worker from before them. That worker reads any row it leases as a table of
 * its own: one with a table name it drops and rebuilds from the file, and on a
 * delete it drops the table the row names. So these rows are a kind it never
 * takes from the queue, and they name no table.
 *
 * The statements below are that worker's own (`apps/executor/src/ingest/jobs.ts`
 * on `main` at fc5e54cd), kept word for word apart from what they return.
 */
const OLD_LEASE = `UPDATE csv_upload
        SET status = CASE WHEN status = 'queued' THEN 'loading' ELSE status END,
            lease_owner = $1,
            lease_expires_at = now() + make_interval(secs => $2::double precision / 1000),
            attempts = attempts + 1,
            updated_at = now()
      WHERE id = (
        SELECT id FROM csv_upload
         WHERE next_attempt_at <= now()
           AND (
             (status = 'queued' AND kind = 'load')
             OR (status IN ('loading', 'dropping')
                 AND (lease_expires_at IS NULL OR lease_expires_at < now()))
           )
         ORDER BY next_attempt_at, created_at
         LIMIT 1
         FOR UPDATE SKIP LOCKED
      )
      RETURNING id, table_name AS "tableName"`;
const OLD_ASSIGN_TABLE = `UPDATE csv_upload SET table_name = $3, columns = $4::jsonb, updated_at = now()
      WHERE id = $1 AND lease_owner = $2 AND status = 'loading'
      RETURNING id`;

const ORGANIZATION = `iso-csv-${randomUUID().slice(0, 8)}`;
const STORE = `iso-store-${randomUUID().slice(0, 8)}`;
const OLD_WORKER = "worker-before-csv-07";
let pool: pg.Pool;

async function cleanup() {
  await db.delete(csvUploads).where(eq(csvUploads.organizationId, ORGANIZATION));
  await db.delete(uploadStores).where(eq(uploadStores.id, STORE));
}

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: process.env.ISOLATION_DATABASE_URL });
  await cleanup();
  await db.insert(uploadStores).values({
    id: STORE,
    host: "https://store.isolation.test:8443",
    region: "isolation",
    maxBytes: 1_000_000_000,
  });
});

afterAll(async () => {
  await cleanup();
  await pool.end();
});

type Row = Partial<typeof csvUploads.$inferInsert> & {
  status: (typeof csvUploads.$inferInsert)["status"];
};

async function insert(projectId: string, row: Row) {
  const id = randomUUID();
  await db.insert(csvUploads).values({
    id,
    organizationId: ORGANIZATION,
    projectId,
    storeId: STORE,
    filename: "file.csv",
    format: "CSV",
    sizeBytes: 10,
    ...row,
  });
  return id;
}

/** A project with a loaded table `orders`, and an append and a replace queued for it. */
async function project() {
  const projectId = randomUUID();
  const target = await insert(projectId, { status: "loaded", tableName: "orders" });
  const into = (mode: "append" | "replace") =>
    insert(projectId, { kind: "load_into", mode, targetUploadId: target, status: "queued" });
  return { projectId, target, append: await into("append"), replace: await into("replace") };
}

/** Everything the old worker would take right now, in the order it would. */
async function oldWorkerTakes() {
  const taken: { id: string; tableName: string | null }[] = [];
  for (let round = 0; round < 50; round += 1) {
    const { rows } = await pool.query(OLD_LEASE, [OLD_WORKER, 300_000]);
    if (!rows[0]) break;
    taken.push(rows[0]);
  }
  return taken;
}

const statusOf = async (id: string) =>
  (await db.select({ status: csvUploads.status }).from(csvUploads).where(eq(csvUploads.id, id)))[0]
    ?.status;

describe("an append or replace beside an older worker", () => {
  it("is never taken from the queue by that worker, which still takes new files", async () => {
    const { projectId, append, replace } = await project();
    const fresh = await insert(projectId, { status: "queued" });

    const taken = (await oldWorkerTakes()).map((row) => row.id);

    expect(taken).toContain(fresh);
    expect(taken).not.toContain(append);
    expect(taken).not.toContain(replace);
    expect(await statusOf(append)).toBe("queued");
    expect(await statusOf(replace)).toBe("queued");
  });

  it("names no table, so that worker has none to drop or rebuild if it does hold one", async () => {
    const { append, replace } = await project();
    // The two ways it can still come to hold one: a delete, and a load whose
    // worker died (any kind is taken once its lease has run out).
    await db.update(csvUploads).set({ status: "dropping" }).where(eq(csvUploads.id, append));
    await db
      .update(csvUploads)
      .set({ status: "loading", leaseOwner: "gone", leaseExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(csvUploads.id, replace));

    const taken = await oldWorkerTakes();
    // Its delete drops `job.tableName`, and its load rebuilds it: there is none.
    expect(taken.find((row) => row.id === append)).toEqual({ id: append, tableName: null });
    expect(taken.find((row) => row.id === replace)).toEqual({ id: replace, tableName: null });
    // With no name it reads the load as a new file and assigns one: refused,
    // so it can't finish a table of its own in the row's place either.
    await expect(pool.query(OLD_ASSIGN_TABLE, [replace, OLD_WORKER, "file", "[]"])).rejects.toThrow(
      /csv_upload_mode_check/,
    );
  });

  it("can't be written any other way", async () => {
    const { projectId, target } = await project();
    const into = { mode: "append" as const, targetUploadId: target, status: "queued" as const };
    // The kind the old worker leases.
    await expect(insert(projectId, { ...into, kind: "load" })).rejects.toThrow();
    // A table name, as these rows carried before.
    await expect(
      insert(projectId, { ...into, kind: "load_into", tableName: "orders" }),
    ).rejects.toThrow();
    // And a new file is never the new kind.
    await expect(insert(projectId, { kind: "load_into", status: "queued" })).rejects.toThrow();
    await expect(
      pool.query(`UPDATE csv_upload SET table_name = 'orders' WHERE target_upload_id = $1`, [
        target,
      ]),
    ).rejects.toThrow(/csv_upload_mode_check/);
  });

  it("still shows the table its rows go to, and counts as a file but not a table", async () => {
    const { projectId, target, append, replace } = await project();

    const listed = await listProjectUploads(projectId);
    expect(listed).toHaveLength(3);
    for (const row of listed) expect(row.tableName).toBe("orders");
    expect(await getProjectUpload(projectId, append)).toMatchObject({
      mode: "append",
      targetUploadId: target,
      tableName: "orders",
    });
    // Another project can't read it, with or without its target.
    expect(await getProjectUpload(randomUUID(), replace)).toBeNull();

    // A row pointing at another project's table (the service never writes
    // one) is shown no name from it.
    const stray = await insert(randomUUID(), {
      kind: "load_into",
      mode: "append",
      targetUploadId: target,
      status: "queued",
    });
    const [strayRow] = await db
      .select({ projectId: csvUploads.projectId })
      .from(csvUploads)
      .where(eq(csvUploads.id, stray));
    expect((await getProjectUpload(strayRow!.projectId, stray))?.tableName).toBeNull();
    await db.delete(csvUploads).where(eq(csvUploads.id, stray));

    expect(await pendingIntoTarget(projectId, target)).toEqual({ append: 1, replace: 1 });
    expect(await projectUploadUsage(projectId)).toEqual({ tables: 1, bytes: 30 });
    // Only a table-making row is a target.
    expect(await getUploadTarget(projectId, target)).toEqual({ id: target, tableName: "orders" });
    expect(await getUploadTarget(projectId, append)).toBeNull();
  });
});
