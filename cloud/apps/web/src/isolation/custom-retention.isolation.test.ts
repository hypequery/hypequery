import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

/**
 * Custom retention periods against a real, migrated Postgres: each
 * organisation's jobs and pages go by its own periods, a missing or
 * out-of-range one means the default, and a change is audited or not made.
 */

import { db } from "@/db";
import {
  assistantThreads,
  auditEvents,
  embedThreads,
  gatewayRequestLogs,
  organizationRetention,
} from "@/db/schema";
import { listPublishedThreads } from "@/lib/assistant/threads";
import { listThreads } from "@/lib/embed-chat/store";
import { getRequestLogOverview } from "@/lib/request-logs/store";
import type { RetentionChanges } from "@/lib/retention/periods";
import { changeRetention, readProjectRetentionDays, readRetention } from "@/lib/retention/store";
import { enforceEmbedThreadRetention } from "../../scripts/cleanup-embed-threads.mjs";
import { enforceRequestLogRetention } from "../../scripts/cleanup-request-logs.mjs";
import { enforceRetention } from "../../scripts/cleanup-retention.mjs";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

const DAY = 24 * 60 * 60 * 1_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

let acme: SeededOrganisation;
let globex: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
});
beforeEach(async () => {
  await db.delete(organizationRetention);
  for (const org of [acme, globex]) {
    await db.delete(auditEvents).where(eq(auditEvents.organizationId, org.organizationId));
    await db.delete(gatewayRequestLogs).where(eq(gatewayRequestLogs.projectId, org.production.id));
    await db.delete(assistantThreads).where(eq(assistantThreads.projectId, org.production.id));
    await db.delete(embedThreads).where(eq(embedThreads.projectId, org.production.id));
  }
});
afterAll(async () => {
  await purgeIsolationRows();
});

const change = (org: SeededOrganisation, changes: RetentionChanges, confirmed = true) =>
  changeRetention({
    organizationId: org.organizationId,
    actor: { type: "user", userId: org.ownerId },
    changes,
    confirmed,
  });

/** One log, one of each chat and one audit event of this age, in a project of `org`. */
async function seedHistory(org: SeededOrganisation, days: number) {
  const projectId = org.production.id;
  await db.insert(gatewayRequestLogs).values({
    requestId: randomUUID(),
    traceId: randomUUID().replaceAll("-", ""),
    projectId,
    transport: "rest",
    operation: "dataset-query",
    method: "POST",
    path: `/${days}`,
    status: 200,
    durationMs: 1,
    cacheStatus: "not-applicable",
    actorKind: "session",
    actorId: org.ownerId,
    outcomeCategory: "success",
    startedAt: ago(days),
    completedAt: ago(days),
  });
  await db.insert(assistantThreads).values({
    projectId,
    userId: org.ownerId,
    kind: "published",
    title: String(days),
    lastActivityAt: ago(days),
  });
  await db.insert(embedThreads).values({
    projectId,
    tenantKey: "northwind",
    ownerSubject: "user-17",
    accessKey: "full",
    title: String(days),
    lastActivityAt: ago(days),
  });
  await db.insert(auditEvents).values({
    id: randomUUID(),
    organizationId: org.organizationId,
    actorType: "system",
    action: "release.published",
    targetType: "release",
    targetId: String(days),
    createdAt: ago(days),
  });
}

const ascending = (days: readonly number[]) => [...days].sort((a, b) => a - b);

/** The ages still stored, for each kind of history. */
async function stored(org: SeededOrganisation) {
  const projectId = org.production.id;
  const logs = await db
    .select({ path: gatewayRequestLogs.path })
    .from(gatewayRequestLogs)
    .where(eq(gatewayRequestLogs.projectId, projectId));
  const chats = await db
    .select({ title: assistantThreads.title })
    .from(assistantThreads)
    .where(eq(assistantThreads.projectId, projectId));
  const embedded = await db
    .select({ title: embedThreads.title })
    .from(embedThreads)
    .where(eq(embedThreads.projectId, projectId));
  const audit = await db
    .select({ target: auditEvents.targetId, action: auditEvents.action })
    .from(auditEvents)
    .where(eq(auditEvents.organizationId, org.organizationId));
  return {
    logs: ascending(logs.map((row) => Number(row.path!.slice(1)))),
    chats: ascending(chats.map((row) => Number(row.title))),
    embedded: ascending(embedded.map((row) => Number(row.title))),
    audit: ascending(
      audit.filter((row) => row.action === "release.published").map((row) => Number(row.target)),
    ),
  };
}

/** The ages the app's own pages still show. */
async function shown(org: SeededOrganisation) {
  const projectId = org.production.id;
  const logs = await getRequestLogOverview(projectId, {});
  const chats = await listPublishedThreads({ projectId, userId: org.ownerId });
  const embedded = await listThreads({
    projectId,
    tenantKey: "northwind",
    subject: "user-17",
    accessKey: "full",
  });
  return {
    logs: ascending(logs.entries.map((entry) => Number(entry.path!.slice(1)))),
    chats: ascending(chats.threads.map((thread) => Number(thread.title))),
    embedded: ascending(embedded.map((thread) => Number(thread.title))),
  };
}

async function runJobs() {
  const client = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    // Small batches, so each job goes round more than once.
    await enforceRequestLogRetention(client, { batchSize: 2 });
    await enforceEmbedThreadRetention(client, { batchSize: 2 });
    await enforceRetention(client, { batchSize: 2 });
  } finally {
    await client.end();
  }
}

const AGES = [1, 6, 8, 20, 89, 91, 150, 399, 401, 800];

describe("custom retention (real Postgres)", () => {
  it("keeps today's periods for an organisation that has set nothing", async () => {
    for (const days of AGES) await seedHistory(acme, days);
    expect(await shown(acme)).toEqual({
      logs: [1, 6],
      chats: [1, 6, 8, 20, 89],
      embedded: [1, 6, 8, 20, 89],
    });
    await runJobs();
    expect(await stored(acme)).toEqual({
      logs: [1, 6],
      chats: [1, 6, 8, 20, 89],
      embedded: [1, 6, 8, 20, 89],
      audit: [1, 6, 8, 20, 89, 91, 150, 399],
    });
  });

  it("deletes and shows by each organisation's own periods, longer and shorter", async () => {
    await change(acme, { requestLogs: 100, chats: 200, auditLog: 500 });
    await change(globex, { requestLogs: 3, chats: 10, auditLog: 100 });
    for (const org of [acme, globex]) for (const days of AGES) await seedHistory(org, days);

    const longer = {
      logs: [1, 6, 8, 20, 89, 91],
      chats: [1, 6, 8, 20, 89, 91, 150],
      embedded: [1, 6, 8, 20, 89, 91, 150],
    };
    const shorter = { logs: [1], chats: [1, 6, 8], embedded: [1, 6, 8] };
    // Hidden at once, before any job has run.
    expect(await shown(acme)).toEqual(longer);
    expect(await shown(globex)).toEqual(shorter);
    await runJobs();
    expect(await stored(acme)).toEqual({
      ...longer,
      audit: [1, 6, 8, 20, 89, 91, 150, 399, 401],
    });
    expect(await stored(globex)).toEqual({ ...shorter, audit: [1, 6, 8, 20, 89, 91] });
  });

  it("reads an out-of-range period as the default, in the pages and the jobs", async () => {
    // Only possible past the table's own checks, which refuse it.
    const checks = [
      ["organization_retention_request_log_days_check", "request_log_days", 0],
      ["organization_retention_chat_days_check", "chat_days", -5],
      ["organization_retention_audit_log_days_check", "audit_log_days", 1],
    ] as const;
    const existing = await db.execute<{ conname: string; definition: string }>(sql`
      SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conrelid = 'organization_retention'::regclass AND contype = 'c'
    `);
    expect(existing.rows).toHaveLength(checks.length);
    for (const [, column, days] of checks)
      await expect(
        db.execute(
          sql`INSERT INTO organization_retention (organization_id, ${sql.raw(column)}) VALUES (${acme.organizationId}, ${days})`,
        ),
      ).rejects.toThrow();
    for (const { conname } of existing.rows)
      await db.execute(
        sql`ALTER TABLE organization_retention DROP CONSTRAINT ${sql.identifier(conname)}`,
      );
    try {
      await db.insert(organizationRetention).values({
        organizationId: acme.organizationId,
        requestLogDays: 0,
        chatDays: -5,
        auditLogDays: 1,
      });
      for (const days of AGES) await seedHistory(acme, days);
      expect(await shown(acme)).toMatchObject({ logs: [1, 6], chats: [1, 6, 8, 20, 89] });
      expect(await readProjectRetentionDays(acme.production.id, "requestLogs")).toBe(7);
      await runJobs();
      expect(await stored(acme)).toEqual({
        logs: [1, 6],
        chats: [1, 6, 8, 20, 89],
        embedded: [1, 6, 8, 20, 89],
        audit: [1, 6, 8, 20, 89, 91, 150, 399],
      });
    } finally {
      await db.delete(organizationRetention);
      for (const { conname, definition } of existing.rows)
        await db.execute(
          sql`ALTER TABLE organization_retention ADD CONSTRAINT ${sql.identifier(conname)} ${sql.raw(definition)}`,
        );
    }
  });

  it("saves one organisation's periods with an audit event, and touches no other's", async () => {
    await change(globex, { chats: 30 });
    expect(await change(acme, { requestLogs: 30, auditLog: 400 })).toEqual({
      status: "saved",
      settings: { requestLogs: 30, chats: null, auditLog: null },
    });
    expect(await change(acme, { requestLogs: 14 })).toMatchObject({ status: "saved" });
    expect(await readRetention(acme.organizationId)).toEqual({
      requestLogs: 14,
      chats: null,
      auditLog: null,
    });
    expect(await readRetention(globex.organizationId)).toEqual({
      requestLogs: null,
      chats: 30,
      auditLog: null,
    });
    expect(await readProjectRetentionDays(acme.staging.id, "requestLogs")).toBe(14);
    expect(await readProjectRetentionDays(globex.production.id, "requestLogs")).toBe(7);

    const events = await db
      .select({ metadata: auditEvents.metadata, actor: auditEvents.actorUserId })
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, acme.organizationId))
      .orderBy(auditEvents.createdAt);
    expect(events).toEqual([
      { actor: acme.ownerId, metadata: { requestLogDays: 30, previousRequestLogDays: 7 } },
      { actor: acme.ownerId, metadata: { requestLogDays: 14, previousRequestLogDays: 30 } },
    ]);
  });

  it("saves and records nothing until a shorter period is confirmed", async () => {
    expect(await change(acme, { requestLogs: 3, chats: 200 }, false)).toEqual({
      status: "unconfirmed",
      shortened: ["requestLogs"],
    });
    expect(await readRetention(acme.organizationId)).toEqual({
      requestLogs: null,
      chats: null,
      auditLog: null,
    });
    expect(
      await db
        .select()
        .from(auditEvents)
        .where(inArray(auditEvents.organizationId, [acme.organizationId])),
    ).toEqual([]);
  });

  it("keeps both changes when two people save at once, each recorded", async () => {
    await Promise.all([change(acme, { requestLogs: 30 }), change(acme, { chats: 120 })]);
    expect(await readRetention(acme.organizationId)).toEqual({
      requestLogs: 30,
      chats: 120,
      auditLog: null,
    });
    const events = await db
      .select({ metadata: auditEvents.metadata })
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, acme.organizationId));
    expect(events).toHaveLength(2);
  });
});
