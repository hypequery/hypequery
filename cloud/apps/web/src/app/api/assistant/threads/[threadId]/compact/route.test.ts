import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  checkAiCredit: vi.fn(),
  readThread: vi.fn(),
  claimTurn: vi.fn(),
  releaseTurn: vi.fn(),
  saveCompaction: vi.fn(),
  compactTranscript: vi.fn(),
  publishedMode: vi.fn(),
}));

vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: vi.fn(async () => ({
    userId: "user-id",
    target: { project: { id: "project-id" } },
    context: { organization: { id: "organization-id" } },
  })),
  draftErrorResponse: (_error: unknown, action: string) =>
    Response.json({ error: `Could not ${action}.` }, { status: 500 }),
  json: (body: unknown, status = 200) => Response.json(body, { status }),
}));
vi.mock("@/lib/config/server-environment", () => ({
  serverEnvironment: () => ({ anthropicApiKey: "test-key" }),
}));
vi.mock("@/lib/billing/plan-enforcement", () => ({ checkAiCredit: mocks.checkAiCredit }));
vi.mock("@/lib/control-plane/member-contract", () => ({ readMemberContract: vi.fn() }));
vi.mock("@/lib/assistant/threads", () => ({
  readThread: mocks.readThread,
  claimTurn: mocks.claimTurn,
  releaseTurn: mocks.releaseTurn,
  saveCompaction: mocks.saveCompaction,
}));
vi.mock("@/lib/assistant/chat", () => ({
  CompactionError: class extends Error {},
  compactTranscript: mocks.compactTranscript,
}));
vi.mock("@/lib/assistant/mode", () => ({
  publishedMode: mocks.publishedMode,
  threadView: (thread: { id: string }) => ({ id: thread.id }),
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ loadOrCreateDraft: vi.fn() }));

import { PLAN_CATALOG } from "@/lib/billing/plan-catalog";
import { planLimitRefusal } from "@/lib/billing/plan-limits";
import { POST } from "./route";

const THREAD_ID = "22222222-2222-4222-8222-222222222222";
const thread = {
  id: THREAD_ID,
  kind: "published",
  messages: [
    { role: "user", content: "Hi" },
    { role: "assistant", content: [{ type: "text", text: "Hello." }] },
  ],
};
const compact = () =>
  POST(
    new Request(`https://cloud.hypequery.com/api/assistant/threads/${THREAD_ID}/compact`, {
      method: "POST",
    }),
    { params: Promise.resolve({ threadId: THREAD_ID }) },
  );

describe("compacting a chat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkAiCredit.mockResolvedValue(null);
    mocks.readThread.mockResolvedValue(thread);
    mocks.publishedMode.mockResolvedValue({ kind: "published" });
    mocks.claimTurn.mockResolvedValue({ messages: thread.messages, claim: new Date() });
    mocks.compactTranscript.mockResolvedValue({ messages: [], contextTokens: 10 });
  });

  it("summarizes when the plan has AI credit left, with no daily ceiling", async () => {
    expect((await compact()).status).toBe(200);
    expect(mocks.checkAiCredit).toHaveBeenCalledWith("organization-id");
    expect(mocks.compactTranscript).toHaveBeenCalledOnce();
    expect(mocks.compactTranscript).toHaveBeenCalledWith(
      expect.objectContaining({ model: "claude-sonnet-5-5" }),
    );
  });

  it("refuses a trial at $5 of AI credit before the model is called", async () => {
    const refusal = planLimitRefusal("aiCredit", "beta", PLAN_CATALOG.beta, new Date());
    mocks.checkAiCredit.mockResolvedValueOnce(refusal);
    const response = await compact();
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({
      error: refusal.message,
      code: "HQ_CLOUD_PLAN_AI_CREDIT_EXHAUSTED",
    });
    expect(mocks.claimTurn).not.toHaveBeenCalled();
    expect(mocks.compactTranscript).not.toHaveBeenCalled();
  });
});
