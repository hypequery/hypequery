import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  origin: vi.fn(),
  target: vi.fn(),
  draft: vi.fn(),
  draftLedger: vi.fn(),
  live: vi.fn(),
  publishedLedger: vi.fn(),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.origin }));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  readDraft: mocks.draft,
  SemanticDraftConflictError: class extends Error {},
  SemanticDraftNotFoundError: class extends Error {},
  SemanticDraftReadOnlyError: class extends Error {},
  SemanticDraftConnectionError: class extends Error {},
}));
vi.mock("@/lib/clickhouse/test-connection", () => ({
  ClickHouseConnectionError: class extends Error {},
}));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({
  readDraftLedger: mocks.draftLedger,
  readPublishedLedger: mocks.publishedLedger,
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.live,
}));
import { GET } from "./route";
const draftId = "12345678-1234-1234-1234-123456789abc";
const request = (draft?: string) =>
  new Request(`https://cloud.example/api/semantic-draft/ledger${draft ? `?draft=${draft}` : ""}`);
beforeEach(() => {
  vi.resetAllMocks();
  mocks.origin.mockReturnValue(true);
  mocks.context.mockResolvedValue({
    organization: { id: "org" },
    membership: { role: "admin" },
    session: { user: { id: "owner" } },
  });
  mocks.target.mockResolvedValue({
    project: { id: "env" },
    target: { project: "org:project", environment: "production" },
  });
  mocks.draft.mockResolvedValue({
    deploymentDraftId: draftId,
    schema: { database: "analytics", truncated: false, tables: [] },
    contract: { kind: "hypequery-deployment", version: 2, datasets: [] },
    businessProfile: {},
  });
  mocks.draftLedger.mockResolvedValue([{ claim: "Draft only" }]);
  mocks.live.mockResolvedValue({ releaseIdentity: "live-release" });
  mocks.publishedLedger.mockResolvedValue([{ claim: "Published caveat" }]);
});
describe("onboarding ledger API", () => {
  it("reads only the active release snapshot for Published", async () => {
    const response = await GET(request());
    expect(await response.json()).toEqual({ entries: [{ claim: "Published caveat" }] });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.publishedLedger).toHaveBeenCalledWith("env", "live-release");
    expect(mocks.draftLedger).not.toHaveBeenCalled();
  });
  it("scopes an explicit draft to the authorised environment", async () => {
    expect(await (await GET(request(draftId))).json()).toEqual({
      entries: [{ claim: "Draft only" }],
      numberFindings: [],
    });
    expect(mocks.draft).toHaveBeenCalledWith("env", draftId);
    expect(mocks.draftLedger).toHaveBeenCalledWith("env", draftId);
    expect(mocks.publishedLedger).not.toHaveBeenCalled();
    mocks.draft.mockResolvedValue(null);
    expect((await GET(request(draftId))).status).toBe(404);
  });
  it("returns no verification for environments without a live release", async () => {
    mocks.live.mockResolvedValue(undefined);
    expect(await (await GET(request())).json()).toEqual({ entries: [] });
    expect(mocks.publishedLedger).not.toHaveBeenCalled();
  });
  it("rejects cross-origin, unauthenticated and unauthorised reads before loading evidence", async () => {
    mocks.origin.mockReturnValue(false);
    expect((await GET(request())).status).toBe(403);
    mocks.origin.mockReturnValue(true);
    mocks.context.mockResolvedValue(null);
    expect((await GET(request())).status).toBe(401);
    mocks.context.mockResolvedValue({ membership: { role: "analyst" } });
    expect((await GET(request())).status).toBe(403);
    expect(mocks.live).not.toHaveBeenCalled();
    expect(mocks.draftLedger).not.toHaveBeenCalled();
  });
});
