import pg from "pg";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * End users' chat threads against a real Postgres. Turns are stored by
 * the server only; an append that lost a race stores nothing; deleting a
 * thread hides it but still counts toward the daily limit; retention removes
 * inactive threads.
 */

import { db } from "@/db";
import { embedThreads } from "@/db/schema";
import {
  appendTurn,
  claimTurn,
  createThread,
  deleteThread,
  listThreads,
  readThread,
  releaseTurn,
} from "@/lib/embed-chat/store";
import { messagesToday, reserveMessage } from "@/lib/embed-chat/usage-store";
import { RETENTION_PERIODS } from "@/lib/retention/periods";
import {
  deleteDeletedEmbedThreadBatch,
  deleteExpiredThreadBatch,
  deletedEmbedThreadCutoff,
} from "../../scripts/cleanup-embed-threads.mjs";
import { threadAccessKey } from "@/lib/embed-chat/thread-access";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

const RETENTION_MS = RETENTION_PERIODS.chats.defaultDays * 24 * 60 * 60 * 1_000;

let acme: SeededOrganisation;
let globex: SeededOrganisation;

const FULL = threadAccessKey("ps-full", []);
const owner = (subject = "user-17", tenantKey = "northwind", accessKey = FULL) => ({
  projectId: acme.production.id,
  tenantKey,
  subject,
  accessKey,
});

const turn = (text: string, fromEndUser = false) => ({
  role: fromEndUser ? ("user" as const) : ("assistant" as const),
  content: [{ type: "text" as const, text }],
  fromEndUser,
});

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("embedded chat threads (real Postgres)", () => {
  it("stores turns in order and refuses an append that lost a race", async () => {
    const thread = await createThread(owner(), "Carriers");
    expect(
      await appendTurn(owner(), thread.id, 0, [turn("Which carriers?", true), turn("DHL leads.")]),
    ).toBe(true);
    // A second tab that read the thread at the same count loses.
    expect(await appendTurn(owner(), thread.id, 0, [turn("Other question", true)])).toBe(false);
    const read = await readThread(owner(), thread.id);
    expect(read?.messageCount).toBe(2);
    expect(read?.messages.map((message) => [message.seq, message.role])).toEqual([
      [0, "user"],
      [1, "assistant"],
    ]);
  });

  it("keeps each end user to their own threads", async () => {
    const thread = await createThread(owner("alice"), "Mine");
    for (const other of [
      owner("bob"),
      owner("alice", "contoso"),
      // A sibling project of the same organisation, then another organisation.
      { projectId: acme.staging.id, tenantKey: "northwind", subject: "alice", accessKey: FULL },
      {
        projectId: globex.production.id,
        tenantKey: "northwind",
        subject: "alice",
        accessKey: FULL,
      },
    ]) {
      expect(await readThread(other, thread.id)).toBeNull();
      expect(await appendTurn(other, thread.id, 0, [turn("x", true)])).toBe(false);
      expect(await deleteThread(other, thread.id)).toBe(false);
      expect((await listThreads(other)).some((t) => t.id === thread.id)).toBe(false);
    }
  });

  it("opens a thread only under the access it was written with", async () => {
    // The thread's tool results hold rows read under these constraints.
    const team = threadAccessKey("ps-full", [{ filter: "team", operator: "eq", value: "a" }]);
    const thread = await createThread(owner("carol", "northwind", team), "Team A");
    expect(
      await appendTurn(owner("carol", "northwind", team), thread.id, 0, [turn("Rows of team A")]),
    ).toBe(true);
    // The same end user, later minted for another team or a narrower permission set.
    for (const other of [
      threadAccessKey("ps-full", [{ filter: "team", operator: "eq", value: "b" }]),
      threadAccessKey("ps-basic", [{ filter: "team", operator: "eq", value: "a" }]),
      FULL,
    ]) {
      const narrowed = owner("carol", "northwind", other);
      expect(await readThread(narrowed, thread.id)).toBeNull();
      expect(await listThreads(narrowed)).toEqual([]);
      expect(await claimTurn(narrowed, thread.id)).toBeNull();
      expect(await appendTurn(narrowed, thread.id, 1, [turn("x", true)])).toBe(false);
      expect(await deleteThread(narrowed, thread.id)).toBe(false);
    }
    // Back under the original access, everything is there.
    expect((await readThread(owner("carol", "northwind", team), thread.id))?.messageCount).toBe(1);
  });

  it("binds a thread from before access keys to the access that continues it", async () => {
    const thread = await createThread(owner("dave"), "Legacy");
    await db.update(embedThreads).set({ accessKey: null }).where(eq(embedThreads.id, thread.id));
    const other = owner("dave", "northwind", threadAccessKey("ps-other", []));
    expect(await readThread(other, thread.id)).not.toBeNull();
    const claim = new Date();
    expect(await claimTurn(other, thread.id, claim)).toBe(0);
    await releaseTurn(other, thread.id, claim);
    // Now bound to that access: the original one no longer opens it.
    expect(await readThread(owner("dave"), thread.id)).toBeNull();
    expect(await readThread(other, thread.id)).not.toBeNull();
  });

  it("reserves messages atomically up to the limit, per end user and day", async () => {
    const limits = { messagesPerUserPerDay: 5, messagesPerTenantPerDay: 1_000 };
    const reserve = (o: ReturnType<typeof owner>, now?: Date) =>
      reserveMessage(o, acme.organizationId, limits, now);
    const results = await Promise.all(Array.from({ length: 8 }, () => reserve(owner("erin"))));
    expect(results.filter((refused) => refused === null)).toHaveLength(5);
    expect(await messagesToday(owner("erin"))).toBe(5);
    expect(await reserve(owner("erin"))).toBe("user-messages");
    // Another end user, and the same end user in another tenant, have their own allowance.
    expect(await reserve(owner("frank"))).toBeNull();
    expect(await reserve(owner("erin", "contoso"))).toBeNull();
    // Tomorrow starts again.
    expect(await reserve(owner("erin"), new Date(Date.now() + 24 * 60 * 60 * 1_000))).toBeNull();
  });

  it("lets one turn at a time claim a thread, and frees it when stored or released", async () => {
    const thread = await createThread(owner("grace"), "Busy");
    const claims = await Promise.all([
      claimTurn(owner("grace"), thread.id),
      claimTurn(owner("grace"), thread.id),
    ]);
    expect(claims.filter((claim) => claim !== null)).toEqual([0]);
    expect(await appendTurn(owner("grace"), thread.id, 0, [turn("q", true), turn("a")])).toBe(true);
    const first = new Date();
    expect(await claimTurn(owner("grace"), thread.id, first)).toBe(2);
    // Releasing needs the claim being released: a stale one frees nothing.
    await releaseTurn(owner("grace"), thread.id, new Date(first.getTime() - 1_000));
    expect(await claimTurn(owner("grace"), thread.id)).toBeNull();
    await releaseTurn(owner("grace"), thread.id, first);
    const second = new Date();
    expect(await claimTurn(owner("grace"), thread.id, second)).toBe(2);
    // Another end user can't claim it.
    await releaseTurn(owner("grace"), thread.id, second);
    expect(await claimTurn(owner("heidi"), thread.id)).toBeNull();
  });

  it("hides deleted threads and refuses turns on them", async () => {
    const thread = await createThread(owner("carol"), "Gone");
    expect(await deleteThread(owner("carol"), thread.id)).toBe(true);
    expect(await readThread(owner("carol"), thread.id)).toBeNull();
    expect(await claimTurn(owner("carol"), thread.id)).toBeNull();
    expect(await appendTurn(owner("carol"), thread.id, 0, [turn("three", true)])).toBe(false);
  });

  it("removes a deleted thread's transcript a day later, and no one else's", async () => {
    const gone = await createThread(owner("erin"), "Deleted yesterday");
    const recent = await createThread(owner("erin"), "Deleted just now");
    const live = await createThread(owner("erin"), "Still here");
    const elsewhere = await createThread(
      { ...owner("erin"), projectId: globex.production.id },
      "Another organisation",
    );
    await appendTurn(owner("erin"), gone.id, 0, [turn("one", true)]);
    for (const id of [gone.id, recent.id]) await deleteThread(owner("erin"), id);
    await db
      .update(embedThreads)
      .set({ deletedAt: new Date(Date.now() - 25 * 60 * 60 * 1_000) })
      .where(eq(embedThreads.id, gone.id));
    const client = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      expect(await deleteDeletedEmbedThreadBatch(client, deletedEmbedThreadCutoff())).toBe(1);
    } finally {
      await client.end();
    }
    const left = await db
      .select({ id: embedThreads.id })
      .from(embedThreads)
      .where(inArray(embedThreads.id, [gone.id, recent.id, live.id, elsewhere.id]));
    expect(left.map((row) => row.id).sort()).toEqual([recent.id, live.id, elsewhere.id].sort());
  });

  it("hides and then removes threads past retention", async () => {
    const thread = await createThread(owner("dave"), "Old");
    await db
      .update(embedThreads)
      .set({ lastActivityAt: new Date(Date.now() - RETENTION_MS - 60_000) })
      .where(eq(embedThreads.id, thread.id));
    expect(await readThread(owner("dave"), thread.id)).toBeNull();
    expect((await listThreads(owner("dave"))).length).toBe(0);
    // Past retention, appending is refused as well.
    expect(await appendTurn(owner("dave"), thread.id, 0, [turn("late", true)])).toBe(false);
    // The retention job's own statement, on its own connection.
    const client = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      expect(
        await deleteExpiredThreadBatch(client, new Date(), 100, "embed_thread"),
      ).toBeGreaterThanOrEqual(1);
    } finally {
      await client.end();
    }
    const [remaining] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(embedThreads)
      .where(eq(embedThreads.id, thread.id));
    expect(Number(remaining?.count)).toBe(0);
  });
});
