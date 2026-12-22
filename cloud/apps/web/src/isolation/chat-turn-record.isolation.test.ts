import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Turn records against a real Postgres. A recorded turn reads back as
 * it was written for the member whose chat it is, by record and by answer;
 * another member of the same project (an Editor included) and another
 * organisation get nothing; deleting the thread deletes its records.
 */

import { db } from "@/db";
import { chatTurnEvents, chatTurnRecords } from "@/db/schema";
import { createPublishedThread, deleteThread } from "@/lib/assistant/threads";
import { createTurnRecorder } from "@/lib/chat-record/recorder";
import * as store from "@/lib/chat-record/store";
import {
  purgeIsolationRows,
  seedOrganisation,
  seedUser,
  type SeededOrganisation,
} from "./fixtures";

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let colleague: string;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
  colleague = await seedUser("acme-colleague");
});

afterAll(async () => {
  await purgeIsolationRows();
});

async function recordedTurn(owner: { projectId: string; userId: string }) {
  const threadId = await createPublishedThread(owner, "Revenue by region");
  const recorder = createTurnRecorder({
    projectId: owner.projectId,
    surface: "published",
    actor: { kind: "member", userId: owner.userId },
    assistantRequestId: "11111111-2222-4333-8444-555555555555",
    release: { identity: "release-1", activationRevision: "rev-1" },
  });
  recorder.begin({ threadId, turnIndex: 0 }, { question: "Revenue by region" });
  recorder.setup({
    model: "claude-opus-5-5",
    system: [{ text: "You are the assistant." }, { text: "The member flagged an earlier answer" }],
    tools: [{ name: "run_query" }],
  });
  recorder.observeQuery({
    toolUseId: "toolu_refused",
    display: "answer",
    dataset: "orders",
    title: "Revenue",
    query: { measures: ["revenue"] },
    outcome: { ok: false, status: 400, message: "Unknown measure.", code: "HQ_UNKNOWN_FIELD" },
    durationMs: 4,
  });
  await recorder.flush();
  const answerId = `toolu_${crypto.randomUUID().replaceAll("-", "")}`;
  recorder.observeQuery({
    toolUseId: answerId,
    display: "answer",
    dataset: "orders",
    title: "Revenue",
    query: { measures: ["gross_revenue"], dimensions: ["region"] },
    outcome: { ok: true, rows: [{ region: "EU", gross_revenue: 10 }] },
    answer: {
      answerId,
      title: "Revenue",
      dataset: "orders",
      query: { measures: ["gross_revenue"], dimensions: ["region"] },
      chart: { type: "bar" } as never,
    },
    durationMs: 9,
  });
  await recorder.end({ replyText: "EU had 10." });
  return { threadId, recordId: recorder.id, answerId };
}

describe("chat turn records (real Postgres)", () => {
  it("reads back as written, for the chat's own member only", async () => {
    const owner = { projectId: acme.production.id, userId: acme.ownerId };
    const { threadId, recordId, answerId } = await recordedTurn(owner);

    const record = await store.readRecord(owner, recordId);
    expect(record).toMatchObject({
      id: recordId,
      threadId,
      turnIndex: 0,
      surface: "published",
      outcome: "answered",
      releaseIdentity: "release-1",
      assistantRequestId: "11111111-2222-4333-8444-555555555555",
      context: {
        question: "Revenue by region",
        model: "claude-opus-5-5",
        tools: ["run_query"],
      },
    });
    expect(record!.context.prompt?.map((block) => block.name)).toEqual([
      "instructions",
      "diagnose",
    ]);
    expect(record!.events.map((event) => event.kind)).toEqual([
      "query.attempt",
      "query.attempt",
      "interpretation",
      "query.result",
      "answer",
      "claims",
      "turn.end",
    ]);
    expect(record!.events[0]!.body).toMatchObject({ outcome: "refused", code: "HQ_UNKNOWN_FIELD" });
    // Read twice (a reload), the record is the same.
    expect(await store.readRecord(owner, recordId)).toEqual(record);
    expect(await store.readRecordByAnswer(owner, answerId)).toEqual(record);

    // Another member of the same project, and another organisation, see nothing.
    expect(await store.readRecord({ ...owner, userId: colleague }, recordId)).toBeNull();
    expect(await store.readRecordByAnswer({ ...owner, userId: colleague }, answerId)).toBeNull();
    expect(
      await store.readRecord({ projectId: globex.production.id, userId: globex.ownerId }, recordId),
    ).toBeNull();
    expect(
      await store.readRecord({ ...owner, projectId: globex.production.id }, recordId),
    ).toBeNull();
  });

  it("appends outcome events after the turn, for the owner only", async () => {
    const owner = { projectId: acme.production.id, userId: acme.ownerId };
    const { recordId, answerId } = await recordedTurn(owner);
    const refused = await store.appendOutcomeEvent({ ...owner, userId: colleague }, recordId, {
      kind: "feedback",
      body: { rating: "down" },
      answerId,
    });
    expect(refused).toBeNull();
    const seq = await store.appendOutcomeEvent(owner, recordId, {
      kind: "feedback",
      body: { rating: "down" },
      answerId,
      actorId: owner.userId,
    });
    const record = await store.readRecord(owner, recordId);
    expect(record!.events.at(-1)).toMatchObject({ seq, kind: "feedback", actorId: owner.userId });
  });

  it("goes with its thread", async () => {
    const owner = { projectId: acme.production.id, userId: acme.ownerId };
    const { threadId, recordId } = await recordedTurn(owner);
    expect(await deleteThread(owner, threadId)).toBe(true);
    expect(await store.readRecord(owner, recordId)).toBeNull();
    expect(await db.select().from(chatTurnRecords).where(eq(chatTurnRecords.id, recordId))).toEqual(
      [],
    );
    expect(
      await db.select().from(chatTurnEvents).where(eq(chatTurnEvents.recordId, recordId)),
    ).toEqual([]);
  });
});
