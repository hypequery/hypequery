import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  credentials: vi.fn(),
  verify: vi.fn(),
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.authorize,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
  draftErrorResponse: () => Response.json({ error: "conflict" }, { status: 409 }),
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.load,
  saveGrainCheckSchema: mocks.save,
  SemanticDraftConnectionError: class extends Error {},
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  getStoredClickHouseConnection: mocks.credentials,
}));
vi.mock("@hypequery/onboard-engine/grain-check-runner", () => ({
  verifyGrainChecks: mocks.verify,
}));
import { POST } from "./route";
const schema = { database: "db", tables: [{ name: "users", supported: true }], truncated: false };
const auth = {
  draftId: "draft",
  userId: "user",
  target: { project: { id: "env" }, target: { project: "project", environment: "production" } },
};
function request(tables = ["users"], revision = 4) {
  return new Request("https://cloud.example/api/semantic-draft/grain-checks", {
    method: "POST",
    body: JSON.stringify({ tables, revision }),
  });
}
describe("selected-table grain checks API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authorize.mockResolvedValue(auth);
    mocks.load.mockResolvedValue({
      schema,
      revision: 4,
      archived: false,
      setupAnswers: { tables: ["users"] },
    });
    mocks.credentials.mockResolvedValue({ password: "secret" });
    mocks.verify.mockResolvedValue({ ...schema, grainChecks: [{ id: "G2", status: "skipped" }] });
    mocks.save.mockResolvedValue(undefined);
  });
  it("persists only the authenticated draft after a revision-guarded check", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mocks.verify).toHaveBeenCalledWith(
      { password: "secret" },
      expect.any(Function),
      schema,
      ["users"],
    );
    expect(mocks.save).toHaveBeenCalledWith(
      "env",
      "draft",
      4,
      "user",
      expect.objectContaining({ grainChecks: [{ id: "G2", status: "skipped" }] }),
      // The schema the check ran over: newer unbumped evidence makes the write conflict.
      schema,
    );
    expect(await response.json()).toMatchObject({ revision: 5 });
  });
  it.each(["other", "users`;DROP"])(
    "never queries a table outside the discovered selection: %s",
    async (tables) => {
      expect((await POST(request([tables]))).status).toBe(400);
      expect(mocks.verify).not.toHaveBeenCalled();
    },
  );
  it("refuses stale or archived drafts before touching ClickHouse", async () => {
    expect((await POST(request(["users"], 3))).status).toBe(409);
    mocks.load.mockResolvedValue({ schema, revision: 4, archived: true });
    expect((await POST(request())).status).toBe(409);
    expect(mocks.verify).not.toHaveBeenCalled();
  });
  it("does not run queries when authorization fails", async () => {
    mocks.authorize.mockResolvedValue({ response: Response.json({}, { status: 403 }) });
    expect((await POST(request())).status).toBe(403);
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.verify).not.toHaveBeenCalled();
  });
  it("refuses a selection different from the saved onboarding answers", async () => {
    mocks.load.mockResolvedValue({
      schema,
      revision: 4,
      archived: false,
      setupAnswers: { tables: [] },
    });
    expect((await POST(request())).status).toBe(409);
    expect(mocks.verify).not.toHaveBeenCalled();
  });
  it("never reports verification persisted when a concurrent edit wins CAS", async () => {
    mocks.save.mockRejectedValue(new Error("revision conflict"));
    expect((await POST(request())).status).toBe(409);
  });
});
