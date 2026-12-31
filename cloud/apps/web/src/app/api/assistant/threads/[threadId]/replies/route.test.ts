import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), replies: vi.fn(), thread: vi.fn() }));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.authorize,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
}));
vi.mock("@/lib/assistant/threads", () => ({ readThread: mocks.thread }));
vi.mock("@/lib/chat-record/feedback", () => ({ sentRepliesInThread: mocks.replies }));

import { GET } from "./route";

const ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
const get = (id = ID) =>
  GET(new Request(`https://cloud.hypequery.com/api/assistant/threads/${id}/replies`), {
    params: Promise.resolve({ threadId: id }),
  });

describe("the team's replies in a member's chat", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.authorize.mockResolvedValue({ target: { project: { id: "project-id" } }, userId: "u" });
  });

  it("reads only the member's own sent answers in that chat", async () => {
    mocks.replies.mockResolvedValue({ toolu_1: "Sent to your team" });
    expect(await (await get()).json()).toEqual({ replies: { toolu_1: "Sent to your team" } });
    expect(mocks.authorize).toHaveBeenCalledWith(expect.any(Request), false, "chat:ask");
    expect(mocks.replies).toHaveBeenCalledWith({ projectId: "project-id", userId: "u" }, ID);
  });

  it("answers nothing for a chat id that isn't one", async () => {
    expect(await (await get("not-a-uuid")).json()).toEqual({ replies: {} });
    expect(mocks.replies).not.toHaveBeenCalled();
  });
});
