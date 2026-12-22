import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  ref: vi.fn(),
  read: vi.fn(),
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.authorize,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
}));
vi.mock("@/lib/chat-record/feedback", () => ({ feedbackAnswerRef: mocks.ref }));
vi.mock("@/lib/chat-record/store", () => ({ readFlaggedAnswer: mocks.read }));

import { GET } from "./route";

const ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
const get = (id = ID) =>
  GET(new Request(`https://cloud.hypequery.com/api/assistant/inbox/answer?id=${id}`));

describe("an inbox item's answer", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.authorize.mockResolvedValue({ target: { project: { id: "project-id" } }, userId: "u" });
    mocks.ref.mockResolvedValue({ recordId: "record-1", answerId: "toolu_1", tenantId: null });
  });

  it("returns the question and the recorded answer, for Developers and Admins only", async () => {
    const found = { question: "Revenue?", answer: { answerId: "toolu_1", title: "Revenue" } };
    mocks.read.mockResolvedValue(found);
    expect(await (await get()).json()).toEqual(found);
    expect(mocks.authorize).toHaveBeenCalledWith(expect.any(Request), false, "deployment:publish");
    expect(mocks.ref).toHaveBeenCalledWith("project-id", ID);
    expect(mocks.read).toHaveBeenCalledWith("project-id", "record-1", "toolu_1");
  });

  it("refuses an Analyst", async () => {
    mocks.authorize.mockResolvedValue({ response: Response.json({}, { status: 403 }) });
    expect((await get()).status).toBe(403);
    expect(mocks.ref).not.toHaveBeenCalled();
  });

  it("is 404 for another project's item, a deleted chat, or a customer's answer", async () => {
    mocks.ref.mockResolvedValueOnce(null);
    expect((await get()).status).toBe(404);
    mocks.ref.mockResolvedValueOnce({ recordId: null, answerId: "toolu_1", tenantId: null });
    expect((await get()).status).toBe(404);
    mocks.ref.mockResolvedValueOnce({ recordId: "r", answerId: "toolu_1", tenantId: "acme" });
    expect((await get()).status).toBe(404);
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("is 400 without a valid id", async () => {
    expect((await get("nope")).status).toBe(400);
  });
});
