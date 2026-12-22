import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  source: vi.fn(),
  creds: vi.fn(),
  consent: vi.fn(),
  load: vi.fn(),
  inspect: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.auth,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.load,
  SemanticDraftConflictError: class extends Error {},
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  getClickHouseConnection: mocks.source,
  getStoredClickHouseConnection: mocks.creds,
}));
vi.mock("@/lib/clickhouse/query-history-store", () => ({ readHistoryConsent: mocks.consent }));
vi.mock("@/lib/semantic-draft/evidence/query-history", () => ({ saveQueryHistory: mocks.save }));
vi.mock("@hypequery/onboard-engine/query-history", () => ({
  inspectQueryHistory: mocks.inspect,
  historySchemaFingerprint: () => "schema",
}));
import { GET, POST } from "./route";
const source = { host: "https://example.com", database: "analytics", username: "reader" };
const report = {
  schemaFingerprint: "schema",
  consentRevision: 1,
  connectionFingerprint: "source",
  status: "skipped",
};
const request = (revision = 2) =>
  new Request("https://cloud.example/api/semantic-draft/query-history", {
    method: "POST",
    body: JSON.stringify({ revision }),
  });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({
    draftId: "draft",
    userId: "user",
    context: { organization: { id: "org" } },
    target: { project: { id: "env" }, target: {} },
  });
  mocks.source.mockResolvedValue(source);
  mocks.creds.mockResolvedValue({ ...source, password: "secret" });
  mocks.consent.mockResolvedValue({ enabled: true, revision: 1, connectionFingerprint: "source" });
  mocks.load.mockResolvedValue({ revision: 2, schema: { queryHistory: report } });
  mocks.inspect.mockResolvedValue(report);
});
it("returns sanitized observations only after successful CAS persistence", async () => {
  expect((await POST(request())).status).toBe(200);
  expect(mocks.save).toHaveBeenCalledWith(expect.anything(), report, source, "user");
});
it("does not touch credentials or ClickHouse without consent", async () => {
  mocks.consent.mockResolvedValue({ enabled: false });
  expect((await POST(request())).status).toBe(409);
  expect(mocks.creds).not.toHaveBeenCalled();
  expect(mocks.inspect).not.toHaveBeenCalled();
});
it("refuses stale, archived and source-mismatched scans", async () => {
  expect((await POST(request(1))).status).toBe(409);
  mocks.load.mockResolvedValue({ revision: 2, archived: true });
  expect((await POST(request())).status).toBe(409);
  mocks.load.mockResolvedValue({ revision: 2, schema: {} });
  mocks.creds.mockResolvedValue({ ...source, username: "changed" });
  expect((await POST(request())).status).toBe(409);
  expect(mocks.inspect).not.toHaveBeenCalled();
});
it("never logs or echoes ClickHouse error text", async () => {
  mocks.inspect.mockRejectedValue(new Error("SELECT person@example.com"));
  const response = await POST(request());
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("person");
});
it("hides old reports when consent or source changed", async () => {
  mocks.consent.mockResolvedValue({ enabled: true, revision: 2, connectionFingerprint: "new" });
  expect(await (await GET(request())).json()).toMatchObject({ report: null });
});
it("enforces authorization before loading any history", async () => {
  mocks.auth.mockResolvedValue({ response: Response.json({}, { status: 403 }) });
  expect((await POST(request())).status).toBe(403);
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.inspect).not.toHaveBeenCalled();
});
