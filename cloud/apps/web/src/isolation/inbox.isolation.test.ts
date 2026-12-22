import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The Inbox against a real Postgres: a project's open feedback and requests
 * are listed and counted in that project only; closing by hand records who
 * and when, retires a fix waiting in a draft, and moves the item to Closed;
 * an item put in a draft is released when that draft publishes, and opens
 * again when the draft is deleted or the data model reset; an Analyst's
 * correction sent to the team is answer feedback with its trace; another
 * project can't close or draft an item, nor point it at its own draft. An
 * embedded end user can report only their own answer, and it is listed from
 * "A customer", without its answer.
 */

import { db } from "@/db";
import {
  answerFeedback,
  chatTurnEvents,
  chatTurnRecords,
  deploymentDrafts,
  verifiedAnswers,
} from "@/db/schema";
import { closeInboxItem, countOpenInbox, listInbox } from "@/lib/assistant/inbox";
import { recordMetricRequest } from "@/lib/assistant/metric-requests";
import { createPublishedThread } from "@/lib/assistant/threads";
import {
  createFeedback,
  recordDiagnosis,
  releaseDraftCorrections,
  reopenDraftFeedback,
  verifyAnswer,
} from "@/lib/chat-record/feedback";
import { sendCorrectionToTeam, trackFixInDraft } from "@/lib/chat-record/feedback-flow";
import { fileEndUserFeedback } from "@/lib/embed-chat/feedback";
import { createTurnRecorder } from "@/lib/chat-record/recorder";
import {
  readEndUserRecordByAnswer,
  readFlaggedAnswer,
  readRecordByAnswer,
} from "@/lib/chat-record/store";
import { resetDataModel } from "@/lib/semantic-draft/draft/reset-data-model";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let acme: SeededOrganisation;
let globex: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
});
afterAll(purgeIsolationRows);

async function draftOf(projectId: string, userId: string, name: string) {
  const id = randomUUID();
  await db.insert(deploymentDrafts).values({
    id,
    projectId,
    name,
    source: "chat",
    createdByUserId: userId,
  });
  return id;
}

describe("the inbox (real Postgres)", () => {
  it("lists, counts and closes a project's items, in that project only", async () => {
    const projectId = acme.production.id;
    const userId = acme.ownerId;
    const flag = await createFeedback({
      projectId,
      recordId: null,
      answerId: "toolu_inbox_flag",
      authorUserId: userId,
      kind: "flag",
      shared: true,
      text: "Should be net of refunds.",
      summary: { title: "Revenue by region" },
    });
    // Thumbs are signals, never sent: neither is in the Inbox. Nor is a flag nobody sent.
    for (const kind of ["thumbs-up", "thumbs-down", "flag"] as const)
      await createFeedback({
        projectId,
        recordId: null,
        answerId: `toolu_inbox_${kind}`,
        authorUserId: userId,
        kind,
      });
    const request = await recordMetricRequest({ projectId, userId, request: "Churn by plan" });

    expect(await countOpenInbox(projectId)).toBe(2);
    expect(await countOpenInbox(globex.production.id)).toBe(0);
    expect(await listInbox(globex.production.id, "open")).toEqual([]);
    const open = await listInbox(projectId, "open");
    expect(open.map((item) => [item.source, item.id])).toEqual([
      ["request", request.id],
      ["feedback", flag.id],
    ]);

    // Another project's Developer can't close either.
    const outsider = { projectId: globex.production.id, userId: globex.ownerId };
    expect(
      await closeInboxItem({ ...outsider, source: "feedback", id: flag.id, action: "dismissed" }),
    ).toBe(false);
    expect(
      await closeInboxItem({ ...outsider, source: "request", id: request.id, action: "dismissed" }),
    ).toBe(false);

    const owner = { projectId, userId };
    expect(
      await closeInboxItem({ ...owner, source: "feedback", id: flag.id, action: "dismissed" }),
    ).toBe(true);
    // Closed once: a second close finds nothing open.
    expect(
      await closeInboxItem({ ...owner, source: "feedback", id: flag.id, action: "noChange" }),
    ).toBe(false);
    expect(
      await closeInboxItem({ ...owner, source: "request", id: request.id, action: "drafted" }),
    ).toBe(true);
    expect(await countOpenInbox(projectId)).toBe(0);
    const closed = await listInbox(projectId, "closed");
    expect(closed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: flag.id,
          status: "dismissed",
          closedBy: userId,
          closedAt: expect.stringMatching(/^\d{4}-/),
        }),
        expect.objectContaining({ id: request.id, status: "drafted", closedBy: userId }),
      ]),
    );
  });

  it("releases an item put in a draft when that draft publishes", async () => {
    const projectId = acme.production.id;
    const userId = acme.ownerId;
    const flag = await createFeedback({
      projectId,
      recordId: null,
      answerId: "toolu_inbox_draft",
      authorUserId: userId,
      kind: "flag",
      shared: true,
      text: "Add net revenue.",
    });
    const theirs = await draftOf(globex.production.id, globex.ownerId, "their-draft");
    const owner = { projectId, userId, source: "feedback" as const, id: flag.id };
    // A draft of another project doesn't count.
    expect(await closeInboxItem({ ...owner, action: "drafted", draftId: theirs })).toBe(false);
    const draftId = await draftOf(projectId, userId, "inbox-net-revenue");
    expect(await closeInboxItem({ ...owner, action: "drafted", draftId })).toBe(true);
    expect(await listInbox(projectId, "open")).toEqual([
      expect.objectContaining({
        id: flag.id,
        status: "inDraft",
        draft: { id: draftId, name: "inbox-net-revenue" },
      }),
    ]);
    await releaseDraftCorrections({ projectId, draftId, version: 16, releaseIdentity: "r-16" });
    expect(await countOpenInbox(projectId)).toBe(0);
    expect(await listInbox(projectId, "closed")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: flag.id, status: "released", releasedIn: 16 }),
      ]),
    );
  });

  it("dismissing a correction waiting in a draft retires its pending verified answer", async () => {
    const projectId = acme.production.id;
    const userId = acme.ownerId;
    const correction = await createFeedback({
      projectId,
      recordId: null,
      answerId: "toolu_inbox_pending",
      authorUserId: userId,
      kind: "correction",
      status: "inDraft",
      shared: true,
    });
    const pending = await verifyAnswer({
      projectId,
      question: "Inbox pending question",
      dataset: "orders",
      query: { measures: ["net_revenue"] },
      pins: [{ phrase: "revenue", target: "field:orders.net_revenue" }],
      source: { kind: "correction", feedbackId: correction.id },
      status: "pending-release",
      releaseIdentity: null,
      userId,
    });
    await db
      .update(answerFeedback)
      .set({ verifiedAnswerId: pending })
      .where(eq(answerFeedback.id, correction.id));
    expect(
      await closeInboxItem({
        projectId,
        userId,
        source: "feedback",
        id: correction.id,
        action: "dismissed",
      }),
    ).toBe(true);
    const [row] = await db
      .select({ status: verifiedAnswers.status, removedBy: verifiedAnswers.removedByUserId })
      .from(verifiedAnswers)
      .where(eq(verifiedAnswers.id, pending));
    expect(row).toEqual({ status: "removed", removedBy: userId });
  });

  it("opens an item again when its draft is deleted, or the data model reset", async () => {
    const projectId = acme.other.id;
    const userId = acme.ownerId;
    const flag = await createFeedback({
      projectId,
      recordId: null,
      answerId: "toolu_inbox_deleted",
      authorUserId: userId,
      kind: "flag",
      shared: true,
      text: "Add net revenue.",
    });
    const owner = { projectId, userId, source: "feedback" as const, id: flag.id };
    const draftId = await draftOf(projectId, userId, "inbox-deleted");
    expect(await closeInboxItem({ ...owner, action: "drafted", draftId })).toBe(true);
    // Another project's draft id reopens nothing.
    expect(await reopenDraftFeedback({ projectId: globex.production.id, draftId })).toBe(0);
    await db.delete(deploymentDrafts).where(eq(deploymentDrafts.id, draftId));
    expect(await reopenDraftFeedback({ projectId, draftId })).toBe(1);
    expect(await listInbox(projectId, "open")).toEqual([
      expect.objectContaining({ id: flag.id, status: "open", draft: null }),
    ]);

    const again = await draftOf(projectId, userId, "inbox-reset");
    expect(await closeInboxItem({ ...owner, action: "drafted", draftId: again })).toBe(true);
    await resetDataModel(projectId);
    const [row] = await db
      .select({ status: answerFeedback.status, draftId: answerFeedback.draftId })
      .from(answerFeedback)
      .where(eq(answerFeedback.id, flag.id));
    expect(row).toEqual({ status: "open", draftId: null });
  });

  it("stores an Analyst's correction as answer feedback, on the flag the chat diagnosed", async () => {
    const projectId = acme.staging.id;
    const userId = acme.ownerId;
    const owner = { projectId, userId };
    const threadId = await createPublishedThread(owner, "Revenue by region");
    const answerId = `toolu_${randomUUID().replaceAll("-", "")}`;
    const recorder = createTurnRecorder({
      projectId,
      surface: "published",
      actor: { kind: "member", userId },
    });
    recorder.begin({ threadId, turnIndex: 0 }, { question: "Revenue by region" });
    recorder.observeQuery({
      toolUseId: answerId,
      display: "answer",
      dataset: "orders",
      title: "Revenue by region",
      query: { measures: ["gross_revenue"] },
      outcome: { ok: true, rows: [] },
      answer: {
        answerId,
        title: "Revenue by region",
        dataset: "orders",
        query: { measures: ["gross_revenue"] },
        chart: { type: "bar" } as never,
      },
      durationMs: 1,
    });
    await recorder.end();
    const record = (await readRecordByAnswer(owner, answerId))!;
    const diagnosed = await recordDiagnosis({
      projectId,
      recordId: record.id,
      answerId,
      userId,
      diagnosis: { causes: [{ cause: "glossary-missing", evidence: "Not in the glossary." }] },
    });
    // Diagnosed without the member writing anything: not sent, so not in the Inbox yet.
    expect((await listInbox(projectId, "open")).some((item) => item.id === diagnosed.id)).toBe(
      false,
    );
    const fix = { target: "glossary", term: "revenue", meaning: "Net of refunds." };
    const sent = await sendCorrectionToTeam({
      projectId,
      userId,
      record,
      answerId,
      partId: "measure:gross_revenue",
      note: "Revenue should be net of refunds.",
      trace: { answerId, question: "Revenue by region", partId: "measure:gross_revenue", fix },
    });
    // The diagnosed flag takes the correction: one item, not two, sent to the team.
    expect(sent).toEqual(diagnosed);
    const [origin] = await db
      .select({ origin: answerFeedback.origin })
      .from(answerFeedback)
      .where(eq(answerFeedback.id, sent.id));
    expect(origin).toEqual({ origin: "team" });
    // An Editor opens that one answer and its question; another project can't.
    expect(await readFlaggedAnswer(projectId, record.id, answerId)).toEqual({
      question: "Revenue by region",
      answer: expect.objectContaining({ answerId, title: "Revenue by region", dataset: "orders" }),
    });
    expect(await readFlaggedAnswer(globex.production.id, record.id, answerId)).toBeNull();
    const [item] = await listInbox(projectId, "open");
    expect(item).toMatchObject({
      source: "feedback",
      id: diagnosed.id,
      kind: "correction",
      words: "Revenue should be net of refunds.",
      fix: "Add “revenue” to the glossary: Net of refunds.",
      trace: expect.objectContaining({ question: "Revenue by region" }),
    });
    // Start a draft, publish it: the correction is released, like other feedback.
    const draftId = await draftOf(projectId, userId, "inbox-analyst-fix");
    expect(
      await closeInboxItem({
        ...owner,
        source: "feedback",
        id: sent.id,
        action: "drafted",
        draftId,
      }),
    ).toBe(true);
    await releaseDraftCorrections({ projectId, draftId, version: 3, releaseIdentity: "r-3" });
    expect(await listInbox(projectId, "closed")).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: sent.id, status: "released" })]),
    );
    // Sent again after the release: a new, numbered correction.
    const later = await sendCorrectionToTeam({ projectId, userId, record, answerId, trace: {} });
    expect(later.number).toBe(sent.number + 1);
  });

  it("leaves out an Editor's own correction saved straight into a draft", async () => {
    const projectId = acme.staging.id;
    const userId = acme.ownerId;
    const owner = { projectId, userId };
    const threadId = await createPublishedThread(owner, "Fares");
    const answerId = `toolu_${randomUUID().replaceAll("-", "")}`;
    const recorder = createTurnRecorder({
      projectId,
      surface: "published",
      actor: { kind: "member", userId },
    });
    recorder.begin({ threadId, turnIndex: 0 }, { question: "Fares in GBP" });
    recorder.observeQuery({
      toolUseId: answerId,
      display: "answer",
      dataset: "trips",
      title: "Fares",
      query: { measures: ["fare_revenue"] },
      outcome: { ok: true, rows: [] },
      answer: {
        answerId,
        title: "Fares",
        dataset: "trips",
        query: { measures: ["fare_revenue"] },
        chart: { type: "bar" } as never,
      },
      durationMs: 1,
    });
    await recorder.end();
    const record = (await readRecordByAnswer(owner, answerId))!;
    const before = await countOpenInbox(projectId);
    const draftId = await draftOf(projectId, userId, "plan-synonyms");
    const fix = {
      target: "field-metadata" as const,
      dataset: "trips",
      field: "fare_revenue",
      synonyms: ["GBP"],
    };
    await trackFixInDraft({ ...owner, record, answerId, fix, draftId, draftName: "plan-synonyms" });
    const [row] = await db
      .select({
        origin: answerFeedback.origin,
        status: answerFeedback.status,
        fix: answerFeedback.fix,
      })
      .from(answerFeedback)
      .where(eq(answerFeedback.answerId, answerId));
    expect(row).toEqual({ origin: "staged", status: "inDraft", fix });
    // Already acted on: neither listed nor counted, open or closed.
    expect(await countOpenInbox(projectId)).toBe(before);
    const listed = [
      ...(await listInbox(projectId, "open")),
      ...(await listInbox(projectId, "closed")),
    ];
    expect(listed.filter((item) => item.title === "Fares")).toEqual([]);
  });

  it("lists a problem a member reported in their words, as sent", async () => {
    const projectId = acme.other.id;
    const userId = acme.ownerId;
    const reported = await recordDiagnosis({
      projectId,
      recordId: null as never,
      answerId: "toolu_inbox_reported",
      userId,
      text: "Fares should be in GBP.",
      summary: { question: "Fares last week", title: "Fares" },
      diagnosis: { causes: [{ cause: "glossary-missing", evidence: "GBP isn't defined." }] },
    });
    expect(await listInbox(projectId, "open")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: reported.id,
          question: "Fares last week",
          words: "Fares should be in GBP.",
        }),
      ]),
    );
  });

  it("lists an embedded customer's report as from A customer, without its answer", async () => {
    const projectId = globex.production.id;
    const before = await countOpenInbox(projectId);
    // An embedded turn's record, as the embed handler writes it: tenant and usage pseudonym.
    const recordId = randomUUID();
    await db.insert(chatTurnRecords).values({
      id: recordId,
      projectId,
      turnIndex: 0,
      surface: "embed",
      actorKind: "end-user",
      actorId: "cred-isolation",
      endUserSubjectHash: "hash-isolation",
      tenantId: "northwind",
      context: { question: "Revenue last month?" },
    });
    await db.insert(chatTurnEvents).values({
      recordId,
      seq: 1,
      kind: "answer",
      answerId: "toolu_inbox_customer",
      body: { dataset: "orders", title: "Revenue last month", query: { measures: ["revenue"] } },
    });
    const reporter = { projectId, tenantId: "northwind", subjectHash: "hash-isolation" };
    // Only the end user it answered can reach it: not another user, tenant or project.
    expect((await readEndUserRecordByAnswer(reporter, "toolu_inbox_customer"))?.id).toBe(recordId);
    for (const other of [
      { ...reporter, subjectHash: "hash-someone-else" },
      { ...reporter, tenantId: "contoso" },
      { ...reporter, projectId: acme.production.id },
    ])
      expect(await readEndUserRecordByAnswer(other, "toolu_inbox_customer")).toBeNull();
    const limiter = {
      consumeRate: async () => ({ allowed: true }),
      refundRate: async () => undefined,
    } as never;
    expect(
      await fileEndUserFeedback(
        { ...reporter, subjectHash: "hash-someone-else" },
        { answerId: "toolu_inbox_customer", text: "Not mine" },
        { limiter },
      ),
    ).toEqual({ ok: false, reason: "not-found" });
    const filed = await fileEndUserFeedback(
      reporter,
      { answerId: "toolu_inbox_customer", text: "Revenue should exclude refunds." },
      { limiter },
    );
    expect(filed.ok).toBe(true);
    const [row] = await db
      .select()
      .from(answerFeedback)
      .where(eq(answerFeedback.answerId, "toolu_inbox_customer"));
    expect(row).toMatchObject({
      kind: "flag",
      origin: "feedback",
      tenantId: "northwind",
      authorUserId: null,
      text: "Revenue should exclude refunds.",
    });
    expect(row!.sharedAt).toBeInstanceOf(Date);
    expect(await countOpenInbox(projectId)).toBe(before + 1);
    const listed = (await listInbox(projectId, "open")).find((item) => item.id === row!.id);
    expect(listed).toMatchObject({
      from: "A customer",
      words: "Revenue should exclude refunds.",
      title: "Revenue last month",
      // Scoped to that customer: the Inbox doesn't run it as an Editor.
      answer: false,
    });
  });
});
