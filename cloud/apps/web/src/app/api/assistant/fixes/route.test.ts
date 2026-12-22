import { beforeEach, describe, expect, it, vi } from "vitest";

const DRAFT = "11111111-2222-4333-8444-555555555555";

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  readRecordByAnswer: vi.fn(),
  locateRecord: vi.fn(),
  targetById: vi.fn(),
  appendOutcomeEvent: vi.fn(),
  correctionOf: vi.fn(async () => null),
  advanceCorrection: vi.fn(async () => null),
  trackFixInDraft: vi.fn(async () => undefined),
  recordAnswerFeedback: vi.fn(async () => ({ number: 1, verified: false })),
  applyFixToDraft: vi.fn(),
  memberRunQuery: vi.fn(),
  sendCorrectionToTeam: vi.fn(),
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.authorize,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
  draftErrorResponse: () => Response.json({ error: "failed" }, { status: 500 }),
}));
vi.mock("@/lib/chat-record/feedback", () => ({
  correctionOf: mocks.correctionOf,
  advanceCorrection: mocks.advanceCorrection,
}));
vi.mock("@/lib/chat-record/feedback-flow", () => ({
  trackFixInDraft: mocks.trackFixInDraft,
  recordAnswerFeedback: mocks.recordAnswerFeedback,
  sendCorrectionToTeam: mocks.sendCorrectionToTeam,
}));
vi.mock("@/lib/chat-record/store", () => ({
  readRecordByAnswer: mocks.readRecordByAnswer,
  locateRecord: mocks.locateRecord,
  appendOutcomeEvent: mocks.appendOutcomeEvent,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDeploymentTargetByProjectId: mocks.targetById,
}));
vi.mock("@/lib/assistant/fixes", () => ({
  applyFixToDraft: mocks.applyFixToDraft,
  FixStagingError: class extends Error {},
}));
vi.mock("@/lib/analyses/member-query", () => ({ memberRunQuery: mocks.memberRunQuery }));

import { POST as stage } from "./route";
import { POST as preview } from "./preview/route";
import { POST as sendToTeam } from "../corrections/route";

const member = (role: string) => ({
  target: { project: { id: "project-1" }, target: { project: "acme" } },
  userId: "user-1",
  context: { membership: { role }, organization: { id: "org-1" } },
});
const record = {
  id: "record-1",
  threadId: "thread-1",
  turnIndex: 0,
  releaseIdentity: "release-1",
  context: { question: "Revenue by region" },
  events: [
    {
      seq: 1,
      kind: "answer",
      answerId: "toolu_1",
      actorId: null,
      at: "",
      body: {
        answerId: "toolu_1",
        title: "Revenue by region",
        dataset: "orders",
        query: { measures: ["gross_revenue"], dimensions: ["region"] },
      },
    },
  ],
};
const fix = {
  target: "glossary",
  term: "Revenue",
  meaning: "After refunds.",
  field: "orders.net_revenue",
};
const post = (handler: (request: Request) => Promise<Response>, body: unknown) =>
  handler(
    new Request("https://cloud.hypequery.com/api/assistant/fixes", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  vi.resetAllMocks();
  mocks.correctionOf.mockResolvedValue(null);
  mocks.advanceCorrection.mockResolvedValue(null);
  mocks.trackFixInDraft.mockResolvedValue(undefined);
  mocks.recordAnswerFeedback.mockResolvedValue({ number: 1, verified: false });
  mocks.readRecordByAnswer.mockResolvedValue(record);
  mocks.locateRecord.mockResolvedValue({ found: true, projectId: "project-1" });
  mocks.appendOutcomeEvent.mockResolvedValue(2);
});

describe("Open draft with fix", () => {
  it("refuses an Analyst: their fix goes to the team", async () => {
    mocks.authorize.mockResolvedValue(member("analyst"));
    const response = await post(stage, { answerId: "toolu_1", fix, draftId: DRAFT });
    expect(response.status).toBe(403);
    expect(mocks.applyFixToDraft).not.toHaveBeenCalled();
  });

  it("saves an Editor's fix into the chosen draft and records it on the answer", async () => {
    mocks.authorize.mockResolvedValue(member("admin"));
    mocks.applyFixToDraft.mockResolvedValue({
      draftId: DRAFT,
      draftName: "plan-fixes",
      threadId: "t",
      applied: true,
      revision: 5,
    });
    const response = await post(stage, {
      answerId: "toolu_1",
      partId: "measure:gross_revenue",
      fix,
      cause: "glossary-missing",
      draftId: DRAFT,
    });
    expect(await response.json()).toMatchObject({ draftId: DRAFT, applied: true, revision: 5 });
    expect(mocks.applyFixToDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        draftId: DRAFT,
        fix,
        source: expect.objectContaining({ recordId: "record-1", cause: "glossary-missing" }),
      }),
    );
    expect(mocks.appendOutcomeEvent.mock.calls[0]![2]).toMatchObject({ kind: "fix.staged" });
  });

  it("is a 404 for an answer that isn't the member's", async () => {
    mocks.authorize.mockResolvedValue(member("admin"));
    mocks.locateRecord.mockResolvedValue({ found: false, reason: "other-member" });
    const response = await post(stage, { answerId: "toolu_1", fix, draftId: DRAFT });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "trace-other-member" });
    expect(mocks.applyFixToDraft).not.toHaveBeenCalled();
  });

  it("saves the fix in the record's project, not the one the browser has selected", async () => {
    mocks.authorize.mockResolvedValue(member("admin"));
    const other = { project: { id: "project-2" }, target: { project: "beta" } };
    mocks.locateRecord.mockResolvedValue({ found: true, projectId: "project-2" });
    mocks.targetById.mockResolvedValue(other);
    mocks.applyFixToDraft.mockResolvedValue({ draftId: DRAFT, draftName: "d", applied: true });
    expect((await post(stage, { answerId: "toolu_1", fix, draftId: DRAFT })).status).toBe(200);
    expect(mocks.applyFixToDraft).toHaveBeenCalledWith(expect.objectContaining({ target: other }));
    expect(mocks.readRecordByAnswer).toHaveBeenCalledWith(
      { projectId: "project-2", userId: "user-1" },
      "toolu_1",
    );
  });

  it("needs a draft: a new one is created and named first", async () => {
    mocks.authorize.mockResolvedValue(member("admin"));
    expect((await post(stage, { answerId: "toolu_1", fix })).status).toBe(400);
  });
});

describe("fix preview", () => {
  it("runs the answer as it was and with the fix's field, and says the numbers", async () => {
    mocks.authorize.mockResolvedValue(member("analyst"));
    const run = vi.fn(async (_dataset: string, query: { measures: string[] }) => ({
      ok: true,
      rows: [{ region: "EU", [query.measures[0]!]: query.measures[0] === "net_revenue" ? 9 : 10 }],
    }));
    mocks.memberRunQuery.mockReturnValue(run);
    const body = await (
      await post(preview, { answerId: "toolu_1", partId: "measure:gross_revenue", fix })
    ).json();
    expect(body.preview).toMatchObject({ before: 10, after: 9 });
    expect(run).toHaveBeenCalledWith("orders", {
      measures: ["net_revenue"],
      dimensions: ["region"],
    });
    expect(mocks.appendOutcomeEvent.mock.calls[0]![2]).toMatchObject({ kind: "fix.previewed" });
  });
});

describe("Send to the team", () => {
  it("records the correction as answer feedback with a projected trace, not a metric request", async () => {
    mocks.authorize.mockResolvedValue(member("analyst"));
    mocks.sendCorrectionToTeam.mockResolvedValue({ id: "feedback-1", number: 7 });
    const response = await post(sendToTeam, {
      answerId: "toolu_1",
      partId: "measure:gross_revenue",
      note: "Revenue should be net of refunds.",
      fix,
    });
    expect(await response.json()).toMatchObject({ feedbackId: "feedback-1", number: 7 });
    const sent = mocks.sendCorrectionToTeam.mock.calls[0]![0];
    expect(sent).toMatchObject({
      projectId: "project-1",
      userId: "user-1",
      answerId: "toolu_1",
      partId: "measure:gross_revenue",
      note: "Revenue should be net of refunds.",
      record: { id: "record-1" },
      trace: {
        recordId: "record-1",
        answerId: "toolu_1",
        question: "Revenue by region",
        partId: "measure:gross_revenue",
        fix,
      },
    });
    expect(mocks.appendOutcomeEvent.mock.calls.at(-1)![2]).toMatchObject({
      kind: "flag",
      body: { sentToTeam: "feedback-1" },
    });
  });
});
