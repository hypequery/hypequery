import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  readRecordByAnswer: vi.fn(),
  locateRecord: vi.fn(),
  targetById: vi.fn(),
  appendOutcomeEvent: vi.fn(),
  correctionOf: vi.fn(async (): Promise<unknown> => null),
  advanceCorrection: vi.fn(async () => null),
  trackFixInDraft: vi.fn(async () => undefined),
  recordAnswerFeedback: vi.fn(async () => ({ number: 1, verified: false })),
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.authorize,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
}));
vi.mock("@/lib/chat-record/feedback", () => ({
  correctionOf: mocks.correctionOf,
  advanceCorrection: mocks.advanceCorrection,
}));
vi.mock("@/lib/chat-record/feedback-flow", () => ({
  trackFixInDraft: mocks.trackFixInDraft,
  recordAnswerFeedback: mocks.recordAnswerFeedback,
}));
vi.mock("@/lib/chat-record/store", () => ({
  readRecordByAnswer: mocks.readRecordByAnswer,
  locateRecord: mocks.locateRecord,
  appendOutcomeEvent: mocks.appendOutcomeEvent,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDeploymentTargetByProjectId: mocks.targetById,
}));

import { GET } from "./route";
import { POST } from "./events/route";

const params = (answerId = "toolu_1") => ({ params: Promise.resolve({ answerId }) });
const member = (role: string) => ({
  target: { project: { id: "project-1" } },
  userId: "user-1",
  context: { membership: { role }, organization: { id: "org-1" } },
});

/** A record whose answer's measure matched with a score. */
const record = {
  id: "record-1",
  threadId: "thread-1",
  context: {},
  events: [
    {
      seq: 1,
      kind: "resolver",
      answerId: null,
      actorId: null,
      at: "",
      body: {
        resolution: {
          version: 1,
          question: "revenue",
          time: [],
          unmatched: [],
          phrases: [
            {
              id: "p1",
              text: "revenue",
              span: [0, 7],
              label: "Synonym",
              inGlossary: false,
              ambiguous: false,
              candidates: [
                {
                  id: "field:orders.revenue",
                  kind: "field",
                  dataset: "orders",
                  field: "revenue",
                  fieldKind: "measure",
                  label: "Revenue",
                  matchedBy: "synonym",
                  matched: "revenue",
                  score: 94,
                },
              ],
            },
          ],
        },
      },
    },
    {
      seq: 2,
      kind: "answer",
      answerId: "toolu_1",
      actorId: null,
      at: "",
      body: { answerId: "toolu_1", dataset: "orders", query: { measures: ["revenue"] } },
    },
  ],
};

const get = (view = "") =>
  GET(
    new Request(`https://cloud.hypequery.com/api/assistant/answers/toolu_1/record${view}`),
    params(),
  );

describe("an answer's record", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.correctionOf.mockResolvedValue(null);
    mocks.advanceCorrection.mockResolvedValue(null);
    mocks.trackFixInDraft.mockResolvedValue(undefined);
    mocks.recordAnswerFeedback.mockResolvedValue({ number: 1, verified: false });
    mocks.readRecordByAnswer.mockResolvedValue(record);
    mocks.locateRecord.mockResolvedValue({ found: true, projectId: "project-1" });
  });

  it("gives Editors the reading with match scores", async () => {
    mocks.authorize.mockResolvedValue(member("admin"));
    const body = await (await get("")).json();
    expect(body.reading.parts[0]).toMatchObject({ id: "measure:revenue", score: 94 });
    expect(mocks.authorize).toHaveBeenCalledWith(expect.any(Request), false, "chat:ask");
  });

  it("says where the answer's correction stands", async () => {
    mocks.authorize.mockResolvedValue(member("analyst"));
    mocks.correctionOf.mockResolvedValue({
      number: 12,
      status: "inDraft",
      draftName: "fix-revenue",
    });
    const body = await (await get("")).json();
    expect(body.reading.correction).toEqual({
      number: 12,
      status: "inDraft",
      draftName: "fix-revenue",
    });
  });

  it("leaves scores out of everything an Analyst gets", async () => {
    mocks.authorize.mockResolvedValue(member("analyst"));
    const body = await (await get("")).json();
    expect(body.reading.parts[0]).toMatchObject({ id: "measure:revenue" });
    expect(JSON.stringify(body)).not.toContain('"score"');
    // The rest of the record is whole.
    expect(body.record.events[0].body.resolution.phrases[0].candidates[0]).toMatchObject({
      field: "revenue",
      matchedBy: "synonym",
    });
  });

  it("is a 404 for another member's answer: records are as private as threads", async () => {
    mocks.authorize.mockResolvedValue(member("admin"));
    mocks.locateRecord.mockResolvedValue({ found: false, reason: "other-member" });
    const response = await get();
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "trace-other-member" });
    expect(mocks.locateRecord).toHaveBeenCalledWith(
      { organizationId: "org-1", userId: "user-1" },
      { answerId: "toolu_1" },
    );
    expect(mocks.readRecordByAnswer).not.toHaveBeenCalled();
  });

  it("reads the member's record in its own project when the browser has another selected", async () => {
    mocks.authorize.mockResolvedValue(member("admin"));
    mocks.locateRecord.mockResolvedValue({ found: true, projectId: "project-2" });
    mocks.targetById.mockResolvedValue({ project: { id: "project-2" } });
    expect((await get()).status).toBe(200);
    expect(mocks.targetById).toHaveBeenCalledWith("org-1", "project-2");
    expect(mocks.readRecordByAnswer).toHaveBeenCalledWith(
      { projectId: "project-2", userId: "user-1" },
      "toolu_1",
    );
    expect(mocks.correctionOf).toHaveBeenCalledWith("project-2", "toolu_1");
  });

  it.each([
    ["not-saved", "trace-not-saved", "No trace was saved"],
    ["missing", "trace-missing", "deleted"],
  ])("says why when the answer's record is %s", async (reason, code, words) => {
    mocks.authorize.mockResolvedValue(member("analyst"));
    mocks.locateRecord.mockResolvedValue({ found: false, reason });
    const response = await get();
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body.code).toBe(code);
    expect(body.error).toContain(words);
  });
});

describe("outcome events on an answer", () => {
  const post = (body: unknown) =>
    POST(
      new Request("https://cloud.hypequery.com/api/assistant/answers/toolu_1/record/events", {
        method: "POST",
        body: JSON.stringify(body),
      }),
      params(),
    );

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.correctionOf.mockResolvedValue(null);
    mocks.advanceCorrection.mockResolvedValue(null);
    mocks.trackFixInDraft.mockResolvedValue(undefined);
    mocks.recordAnswerFeedback.mockResolvedValue({ number: 1, verified: false });
    mocks.readRecordByAnswer.mockResolvedValue(record);
    mocks.locateRecord.mockResolvedValue({ found: true, projectId: "project-1" });
    mocks.appendOutcomeEvent.mockResolvedValue(3);
  });

  it("records an Editor's thumbs-up as confirming the reading", async () => {
    mocks.authorize.mockResolvedValue(member("admin"));
    expect((await post({ kind: "feedback", rating: "up" })).status).toBe(200);
    expect(mocks.appendOutcomeEvent).toHaveBeenCalledWith(
      { projectId: "project-1", userId: "user-1" },
      "record-1",
      expect.objectContaining({
        kind: "feedback",
        answerId: "toolu_1",
        actorId: "user-1",
        body: { rating: "up", confirmed: true },
      }),
    );
    // Numbered feedback, and an Editor's thumbs-up verifies the reading.
    expect(mocks.recordAnswerFeedback).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "thumbs-up", editor: true, answerId: "toolu_1" }),
    );
  });

  it("records an Analyst's thumbs-up without confirming anything", async () => {
    mocks.authorize.mockResolvedValue(member("analyst"));
    await post({ kind: "feedback", rating: "up" });
    expect(mocks.appendOutcomeEvent.mock.calls[0]![2].body).toEqual({ rating: "up" });
  });

  it("refuses anything but a switch, a rating or a flag", async () => {
    mocks.authorize.mockResolvedValue(member("admin"));
    expect((await post({ kind: "turn.end" })).status).toBe(400);
    expect(mocks.authorize).toHaveBeenCalledWith(expect.any(Request), true, "chat:ask");
  });
});
