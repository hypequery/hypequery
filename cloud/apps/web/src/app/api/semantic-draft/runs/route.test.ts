import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  load: vi.fn(),
  read: vi.fn(),
  prepare: vi.fn(),
  cancel: vi.fn(),
  connection: vi.fn(),
  consent: vi.fn(),
  after: vi.fn(),
  batch: vi.fn(),
}));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.auth,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.load,
  SemanticDraftConflictError: class extends Error {},
  SemanticDraftReadOnlyError: class extends Error {},
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({ getClickHouseConnection: mocks.connection }));
vi.mock("@/lib/clickhouse/query-history-store", () => ({ readHistoryConsent: mocks.consent }));
vi.mock("@/lib/semantic-draft/runs/store", () => ({
  readRun: mocks.read,
  prepareRun: mocks.prepare,
  cancelRun: mocks.cancel,
  RunConflictError: class extends Error {},
}));
vi.mock("@/lib/semantic-draft/runs/worker", () => ({ runBackgroundBatch: mocks.batch }));
import { GET, POST } from "./route";
const runId = "00000000-0000-4000-8000-000000000001";
const state = { id: runId, status: "queued", updatedAt: new Date().toISOString(), cells: [] };
const request = (action = "start", revision = 2) =>
  new Request("https://cloud.example/api/semantic-draft/runs?draft=draft", {
    method: "POST",
    body: JSON.stringify({ action, revision, runId }),
  });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({
    draftId: "draft",
    userId: "user",
    context: { organization: { id: "org" } },
    target: { project: { id: "env" } },
  });
  mocks.load.mockResolvedValue({ projectId: "env", deploymentDraftId: "draft", revision: 2 });
  mocks.connection.mockResolvedValue({ host: "source" });
  mocks.consent.mockResolvedValue({ revision: 1 });
  mocks.read.mockResolvedValue(state);
  mocks.prepare.mockResolvedValue(state);
  mocks.cancel.mockResolvedValue({ ...state, status: "cancelled" });
});
it("schedules one server batch after an authorized start, never from GET", async () => {
  expect((await POST(request())).status).toBe(202);
  expect(mocks.prepare).toHaveBeenLastCalledWith(
    expect.anything(),
    "user",
    { host: "source" },
    1,
    "start",
    runId,
  );
  expect(mocks.batch).not.toHaveBeenCalled();
  await mocks.after.mock.calls[0]![0]();
  expect(mocks.batch).toHaveBeenCalledWith("env", "draft", runId);
  mocks.after.mockClear();
  const data = await (await GET(request())).json();
  expect(data).toMatchObject({ revision: 2, canManage: true, run: { id: runId } });
  expect(mocks.after).not.toHaveBeenCalled();
});
it("blocks unauthorized requests before loading any run", async () => {
  mocks.auth.mockResolvedValue({ response: Response.json({}, { status: 403 }) });
  expect((await POST(request())).status).toBe(403);
  expect((await GET(request())).status).toBe(403);
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.after).not.toHaveBeenCalled();
});
it("requires the current revision and run identity for resume", async () => {
  expect((await POST(request("resume", 1))).status).toBe(409);
  mocks.read.mockResolvedValue({ ...state, id: "other" });
  expect((await POST(request("resume"))).status).toBe(409);
  expect(mocks.prepare).not.toHaveBeenCalled();
});
it("allows cancellation after a checkpoint advanced the draft revision", async () => {
  expect((await POST(request("cancel", 1))).status).toBe(200);
  expect(mocks.cancel).toHaveBeenCalledWith("env", "draft", runId);
  expect(mocks.after).not.toHaveBeenCalled();
});
it("never echoes underlying data or schedules failed writes", async () => {
  mocks.prepare.mockRejectedValue(new Error("SELECT customer_secret"));
  const response = await POST(request());
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("customer_secret");
  expect(mocks.after).not.toHaveBeenCalled();
});
