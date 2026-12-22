import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Corrections and verified answers against a real Postgres. Feedback
 * is numbered per project; a correction moves open → inDraft → released when
 * its draft publishes, and its verified answer becomes active, which a new
 * thread's resolver ranks first; an Editor's confirmation is active at once;
 * a release that drops a field makes a verified answer stale; deleting the
 * thread keeps the correction's status and blanks its text.
 */

import { db } from "@/db";
import { answerFeedback, assistantThreads, deploymentDrafts, verifiedAnswers } from "@/db/schema";
import { createPublishedThread } from "@/lib/assistant/threads";
import { createTurnRecorder } from "@/lib/chat-record/recorder";
import {
  advanceCorrection,
  correctionOf,
  createFeedback,
  recordDiagnosis,
  releaseDraftCorrections,
  removeVerifiedAnswer,
  settledReadings,
  verifyAnswer,
} from "@/lib/chat-record/feedback";
import { buildResolverIndex } from "@/lib/chat-record/resolver/index";
import { resolveQuestion } from "@/lib/chat-record/resolver/resolve";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";

let acme: SeededOrganisation;
let globex: SeededOrganisation;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
});

afterAll(async () => {
  await purgeIsolationRows();
});

const contract = {
  datasets: [
    {
      name: "orders",
      dimensions: [{ name: "region", type: "string", label: "Region" }],
      measures: [
        { name: "gross_revenue", label: "Gross revenue", synonyms: ["revenue"], filters: [] },
        { name: "net_revenue", label: "Net revenue", filters: [] },
      ],
      filters: [],
    },
  ],
} as unknown as ProtocolDeploymentContract;

async function recordedAnswer(owner: { projectId: string; userId: string }) {
  const threadId = await createPublishedThread(owner, "Revenue by region");
  const answerId = `toolu_${randomUUID().replaceAll("-", "")}`;
  const recorder = createTurnRecorder({
    projectId: owner.projectId,
    surface: "published",
    actor: { kind: "member", userId: owner.userId },
  });
  recorder.begin({ threadId, turnIndex: 0 }, { question: "Revenue by region" });
  recorder.observeQuery({
    toolUseId: answerId,
    display: "answer",
    dataset: "orders",
    title: "Revenue by region",
    query: { measures: ["gross_revenue"], dimensions: ["region"] },
    outcome: { ok: true, rows: [] },
    answer: {
      answerId,
      title: "Revenue by region",
      dataset: "orders",
      query: { measures: ["gross_revenue"], dimensions: ["region"] },
      chart: { type: "bar" } as never,
    },
    durationMs: 1,
  });
  await recorder.end();
  return { threadId, answerId, recordId: recorder.id };
}

describe("corrections and verified answers (real Postgres)", () => {
  it("numbers feedback per project", async () => {
    const owner = { projectId: acme.production.id, userId: acme.ownerId };
    const { answerId, recordId } = await recordedAnswer(owner);
    const first = await createFeedback({
      ...owner,
      recordId,
      answerId,
      authorUserId: owner.userId,
      kind: "flag",
    });
    const second = await createFeedback({
      ...owner,
      recordId,
      answerId,
      authorUserId: owner.userId,
      kind: "thumbs-down",
    });
    expect(second.number).toBe(first.number + 1);
    const other = await createFeedback({
      projectId: globex.production.id,
      recordId: null,
      answerId,
      authorUserId: globex.ownerId,
      kind: "flag",
    });
    expect(other.number).toBe(1);
  });

  it("releases a correction with its draft, and a new thread takes the corrected reading", async () => {
    const owner = { projectId: acme.production.id, userId: acme.ownerId };
    const { threadId, answerId, recordId } = await recordedAnswer(owner);
    const correction = await recordDiagnosis({
      projectId: owner.projectId,
      recordId,
      answerId,
      userId: owner.userId,
      nodeId: "measure:gross_revenue",
      text: "Revenue should be net of refunds.",
      diagnosis: { causes: [{ cause: "glossary-missing", evidence: "Not in the glossary." }] },
    });
    await advanceCorrection(owner.projectId, answerId, { status: "previewed" });
    const draftId = randomUUID();
    await db.insert(deploymentDrafts).values({
      id: draftId,
      projectId: owner.projectId,
      name: "fix-revenue",
      source: "chat",
      createdByUserId: owner.userId,
    });
    const previousId = await verifyAnswer({
      projectId: owner.projectId,
      question: "Revenue by region",
      dataset: "orders",
      query: { measures: ["gross_revenue"], dimensions: ["region"] },
      pins: [{ phrase: "revenue", target: "field:orders.gross_revenue" }],
      source: { kind: "confirmation" },
      status: "active",
      releaseIdentity: "release-14",
      userId: owner.userId,
    });
    const verifiedId = await verifyAnswer({
      projectId: owner.projectId,
      question: "Revenue by region",
      dataset: "orders",
      query: { measures: ["net_revenue"], dimensions: ["region"] },
      pins: [{ phrase: "revenue", target: "field:orders.net_revenue" }],
      source: { kind: "correction", feedbackId: correction.id, recordId, answerId },
      status: "pending-release",
      releaseIdentity: null,
      userId: owner.userId,
    });
    // A proposed replacement does not change what Production reads until its draft ships.
    expect(await settledReadings(owner.projectId, () => true)).toEqual([
      expect.objectContaining({ target: "field:orders.gross_revenue" }),
    ]);
    await advanceCorrection(owner.projectId, answerId, {
      status: "inDraft",
      draftId,
      draftName: "fix-revenue",
      verifiedAnswerId: verifiedId,
    });
    expect(await correctionOf(owner.projectId, answerId)).toMatchObject({
      number: correction.number,
      status: "inDraft",
      draftName: "fix-revenue",
    });
    // The pending replacement still is not active; the previous reading remains live.
    expect(await settledReadings(owner.projectId, () => true)).toEqual([
      expect.objectContaining({ target: "field:orders.gross_revenue" }),
    ]);
    expect(
      await releaseDraftCorrections({
        projectId: owner.projectId,
        draftId,
        version: 15,
        releaseIdentity: "release-15",
      }),
    ).toBe(1);
    expect(await correctionOf(owner.projectId, answerId)).toMatchObject({
      status: "released",
      releasedIn: 15,
    });
    const settled = await settledReadings(owner.projectId, () => true);
    expect(settled).toEqual([
      expect.objectContaining({ source: "correction", target: "field:orders.net_revenue" }),
    ]);
    const index = buildResolverIndex({ contract, profile: {}, settled });
    const revenue = resolveQuestion(index, "Revenue by region this month").phrases[0]!;
    expect(revenue.candidates[0]).toMatchObject({
      id: "field:orders.net_revenue",
      matchedBy: "verified",
    });
    const [previous] = await db
      .select({ status: verifiedAnswers.status })
      .from(verifiedAnswers)
      .where(eq(verifiedAnswers.id, previousId));
    expect(previous?.status).toBe("removed");

    // Every deletion path, including automatic retention, keeps the status but blanks the words.
    await db.delete(assistantThreads).where(eq(assistantThreads.id, threadId));
    const [row] = await db
      .select()
      .from(answerFeedback)
      .where(eq(answerFeedback.id, correction.id));
    expect(row).toMatchObject({ status: "released", text: null, recordId: null });
  });

  it("goes stale when the release drops a field it names, and can be removed", async () => {
    const owner = { projectId: acme.production.id, userId: acme.ownerId };
    const id = await verifyAnswer({
      projectId: owner.projectId,
      question: "Refunds by month",
      dataset: "orders",
      query: { measures: ["refunds"] },
      pins: [{ phrase: "refunds", target: "field:orders.refunds" }],
      source: { kind: "confirmation" },
      status: "active",
      releaseIdentity: "release-15",
      userId: owner.userId,
    });
    await settledReadings(owner.projectId, (target) => target !== "field:orders.refunds");
    const [stale] = await db.select().from(verifiedAnswers).where(eq(verifiedAnswers.id, id));
    expect(stale?.status).toBe("stale");
    expect(await removeVerifiedAnswer(owner.projectId, id, owner.userId)).toBe(true);
    expect(await removeVerifiedAnswer(globex.production.id, id, globex.ownerId)).toBe(false);
  });
});
