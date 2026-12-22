import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  manage: vi.fn(),
  source: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.auth,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
}));
vi.mock("@/lib/organizations/capabilities", () => ({ can: mocks.manage }));
vi.mock("@/lib/clickhouse/connection-store", () => ({ getClickHouseConnection: mocks.source }));
vi.mock("@/lib/clickhouse/query-history-store", () => ({ readHistoryConsent: mocks.read }));
vi.mock("@/lib/semantic-draft/evidence/query-history", () => ({ saveHistoryConsent: mocks.save }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  SemanticDraftConflictError: class extends Error {},
}));
import { GET, PATCH } from "./route";
const request = (body: unknown = { enabled: true, expectedRevision: 0, serviceAccounts: [] }) =>
  new Request("https://cloud.example/api/clickhouse/query-history", {
    method: "PATCH",
    body: JSON.stringify(body),
  });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({
    userId: "admin",
    context: { membership: { role: "admin" }, organization: { id: "org" } },
    target: { project: { id: "env" } },
  });
  mocks.manage.mockReturnValue(true);
  mocks.source.mockResolvedValue({ host: "source" });
  mocks.read.mockResolvedValue({ enabled: false, revision: 0 });
  mocks.save.mockResolvedValue({ enabled: true, revision: 1 });
});
it("allows only admins to change consent", async () => {
  mocks.manage.mockReturnValue(false);
  expect((await PATCH(request())).status).toBe(403);
  expect(mocks.save).not.toHaveBeenCalled();
  expect((await GET(request())).status).toBe(200);
});
it("requires a saved connection and strict revision-bound input", async () => {
  mocks.source.mockResolvedValue(null);
  expect((await PATCH(request())).status).toBe(409);
  mocks.source.mockResolvedValue({});
  for (const body of [
    { enabled: true },
    { enabled: true, expectedRevision: 0, serviceAccounts: ["reader' OR 1=1"] },
    { enabled: true, expectedRevision: 0, serviceAccounts: [], report: {} },
  ])
    expect((await PATCH(request(body))).status).toBe(400);
  expect(mocks.save).not.toHaveBeenCalled();
});
it("saves only environment-scoped consent and never executes queries", async () => {
  expect((await PATCH(request())).status).toBe(200);
  expect(mocks.save).toHaveBeenCalledWith("env", "admin", { host: "source" }, 0, true, []);
});
it("rejects authorization before looking up a connection", async () => {
  mocks.auth.mockResolvedValue({ response: Response.json({}, { status: 403 }) });
  expect((await PATCH(request())).status).toBe(403);
  expect(mocks.source).not.toHaveBeenCalled();
});
it("refuses a body over the limit", async () => {
  expect((await PATCH(request({ padding: "x".repeat(9_000) }))).status).toBe(413);
  expect(mocks.save).not.toHaveBeenCalled();
});
