import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The app's assistant chats and memory against a real Postgres: chats are private
 * to the member and project that had them, one per member per draft;
 * claims serialize turns; compaction keeps the member's view; retention
 * removes chats 90 days after their last use; memory is per project and
 * bounded.
 */

import { db } from "@/db";
import { assistantThreads, deploymentDrafts } from "@/db/schema";
import {
  ClaimLostError,
  claimTurn,
  createPublishedThread,
  deleteThread,
  ensureDraftThread,
  finishTurn,
  linkHandoffDraft,
  listPublishedThreads,
  readThread,
  releaseTurn,
  renameThread,
  saveCompaction,
  saveEntries,
} from "@/lib/assistant/threads";
import {
  purgeIsolationRows,
  seedOrganisation,
  seedUser,
  type SeededOrganisation,
} from "./fixtures";
import { CHAT_THREAD_RETENTION_MS } from "@/lib/chat/turn-limits";
import { deleteExpiredThreadBatch } from "../../scripts/cleanup-embed-threads.mjs";

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let colleague: string;

const owner = (userId = acme.ownerId, projectId = acme.production.id) => ({
  projectId,
  userId,
});
const turn = (user: string) => ({
  kind: "turn" as const,
  user,
  replies: ["Sure."],
  steps: [],
  at: new Date().toISOString(),
});

async function seedDraft(projectId: string, name: string) {
  const id = randomUUID();
  await db.insert(deploymentDrafts).values({
    id,
    projectId,
    name,
    source: "chat",
    createdByUserId: acme.ownerId,
  });
  return id;
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
  colleague = await seedUser("acme-colleague");
});

afterAll(async () => {
  await purgeIsolationRows();
});

describe("assistant chats (real Postgres)", () => {
  it("keeps each member's chats to themselves and their project", async () => {
    const id = await createPublishedThread(owner(), "How is revenue defined?");
    for (const other of [
      owner(colleague),
      owner(acme.ownerId, acme.staging.id),
      owner(acme.ownerId, globex.production.id),
    ]) {
      expect(await readThread(other, id)).toBeNull();
      expect(await claimTurn(other, id)).toBeNull();
      expect(await renameThread(other, id, "Mine now")).toBe(false);
      expect(await deleteThread(other, id)).toBe(false);
      expect((await listPublishedThreads(other)).threads.some((thread) => thread.id === id)).toBe(
        false,
      );
    }
    expect((await listPublishedThreads(owner())).threads.map((thread) => thread.title)).toContain(
      "How is revenue defined?",
    );
  });

  it("serializes turns and keeps the member's view across a compaction", async () => {
    const id = await createPublishedThread(owner(), "Orders");
    const first = await claimTurn(owner(), id);
    expect(first).toMatchObject({ messages: [], contextTokens: 0 });
    expect(await claimTurn(owner(), id)).toBeNull();
    await finishTurn(
      owner(),
      id,
      {
        messages: [
          { role: "user", content: "Orders" },
          { role: "assistant", content: [{ type: "text", text: "Sure." }] },
        ],
        entries: [turn("Orders")],
        contextTokens: 12_000,
      },
      first!.claim,
    );
    // The next claim holds the transcript the finished turn stored.
    const second = await claimTurn(owner(), id);
    expect(second?.messages).toHaveLength(2);
    await saveCompaction(
      owner(),
      id,
      {
        messages: [
          {
            role: "assistant",
            content: [{ type: "compaction", content: "Summary.", signature: "s" }],
          },
        ],
        entry: { kind: "compaction", auto: false, at: new Date().toISOString() },
        contextTokens: 300,
      },
      second!.claim,
    );
    // A compaction keeps the claim; the turn or route releases it.
    expect(await claimTurn(owner(), id)).toBeNull();
    await releaseTurn(owner(), id, second!.claim);
    const read = await readThread(owner(), id);
    expect(read).toMatchObject({ contextTokens: 300, compactions: 1 });
    expect(read!.entries.map((entry) => entry.kind)).toEqual(["turn", "compaction"]);
    expect(read!.messages).toHaveLength(1);
  });

  it("refuses writes under a claim that expired and was taken over", async () => {
    const id = await createPublishedThread(owner(), "Slow turn");
    const stale = await claimTurn(owner(), id, new Date(Date.now() - 11 * 60 * 1_000));
    const fresh = await claimTurn(owner(), id);
    expect(fresh).not.toBeNull();
    await saveEntries(owner(), id, [turn("decided")], fresh!.claim);
    await expect(
      finishTurn(owner(), id, { messages: [], entries: [], contextTokens: 0 }, stale!.claim),
    ).rejects.toThrow(ClaimLostError);
    // Releasing a stale claim leaves the newer one in place.
    await releaseTurn(owner(), id, stale!.claim);
    expect(await claimTurn(owner(), id)).toBeNull();
    const read = await readThread(owner(), id);
    expect(read!.entries.map((entry) => entry.kind === "turn" && entry.user)).toEqual(["decided"]);
  });

  it("gives each member one chat per draft, which goes with the draft", async () => {
    const draftId = await seedDraft(acme.production.id, "assistant-iso");
    const mine = await ensureDraftThread(owner(), draftId);
    expect((await ensureDraftThread(owner(), draftId)).id).toBe(mine.id);
    expect((await ensureDraftThread(owner(colleague), draftId)).id).not.toBe(mine.id);
    // Draft chats are not listed with Published chats.
    expect(
      (await listPublishedThreads(owner())).threads.some((thread) => thread.id === mine.id),
    ).toBe(false);
    await db.delete(deploymentDrafts).where(eq(deploymentDrafts.id, draftId));
    expect(await readThread(owner(), mine.id)).toBeNull();
  });

  it("tags a Published chat only with a draft of its own project", async () => {
    const id = await createPublishedThread(owner(), "Add net revenue");
    for (const projectId of [acme.staging.id, globex.production.id]) {
      const elsewhere = await seedDraft(projectId, "not-yours");
      expect(await linkHandoffDraft(owner(), id, elsewhere)).toBe(false);
    }
    const draftId = await seedDraft(acme.production.id, "net-revenue");
    expect(await linkHandoffDraft(owner(), id, draftId)).toBe(true);
    const listed = (await listPublishedThreads(owner())).threads.find((thread) => thread.id === id);
    expect(listed?.handoffDraft).toEqual({ id: draftId, name: "net-revenue" });
  });

  it("expires chats 90 days after their last use; opening one resets the clock", async () => {
    const stale = await createPublishedThread(owner(), "Old");
    const kept = await createPublishedThread(owner(), "Opened");
    const old = new Date(Date.now() - CHAT_THREAD_RETENTION_MS - 60_000);
    for (const id of [stale, kept])
      await db
        .update(assistantThreads)
        .set({ lastActivityAt: old })
        .where(eq(assistantThreads.id, id));
    expect(await readThread(owner(), stale)).toBeNull();
    // Just inside the window, an opened chat is kept for another 90 days.
    await db
      .update(assistantThreads)
      .set({ lastActivityAt: new Date(Date.now() - CHAT_THREAD_RETENTION_MS + 60_000) })
      .where(eq(assistantThreads.id, kept));
    expect(await readThread(owner(), kept)).not.toBeNull();
    const cutoff = new Date(Date.now() - CHAT_THREAD_RETENTION_MS);
    // The retention job's own statement, on its own connection.
    const client = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
      expect(
        await deleteExpiredThreadBatch(client, cutoff, 100, "assistant_thread"),
      ).toBeGreaterThan(0);
    } finally {
      await client.end();
    }
    const left = await db.select({ id: assistantThreads.id }).from(assistantThreads);
    expect(left.map((row) => row.id)).toContain(kept);
    expect(left.map((row) => row.id)).not.toContain(stale);
  });
});
