import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  origin: vi.fn(),
  target: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  active: vi.fn(),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.origin }));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.load,
  saveBusinessProfile: mocks.save,
  SemanticDraftConflictError: class extends Error {},
  SemanticDraftNotFoundError: class extends Error {},
  SemanticDraftReadOnlyError: class extends Error {},
  SemanticDraftConnectionError: class extends Error {},
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.active,
}));
vi.mock("@/lib/clickhouse/test-connection", () => ({
  ClickHouseConnectionError: class extends Error {},
}));
import { SemanticDraftConflictError } from "@/lib/semantic-draft/draft/store";
import { GET, PATCH } from "./route";
const draftId = "12345678-1234-1234-1234-123456789abc";
const request = (body: unknown, draft = draftId) =>
  new Request(
    `https://cloud.example/api/semantic-draft/business-profile${draft ? `?draft=${draft}` : ""}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    },
  );
beforeEach(() => {
  vi.resetAllMocks();
  mocks.origin.mockReturnValue(true);
  mocks.context.mockResolvedValue({
    organization: { id: "org" },
    membership: { role: "admin" },
    session: { user: { id: "member" } },
  });
  mocks.target.mockResolvedValue({ project: { id: "environment" }, target: { project: "acme" } });
  mocks.load.mockResolvedValue({});
  mocks.active.mockResolvedValue({
    businessContext: {
      kind: "hypequery-business-context",
      version: 1,
      summary: "Published team context",
    },
  });
});
describe("business context document API", () => {
  it("reads the live release's business context without creating a draft", async () => {
    const response = await GET(
      new Request("https://cloud.example/api/semantic-draft/business-profile"),
    );
    expect(await response.json()).toEqual({ profile: { summary: "Published team context" } });
    expect(mocks.active).toHaveBeenCalledWith({ project: "acme" });
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it("reads an empty profile when nothing live carries context", async () => {
    mocks.active.mockResolvedValue(undefined);
    const response = await GET(
      new Request("https://cloud.example/api/semantic-draft/business-profile"),
    );
    expect(await response.json()).toEqual({ profile: {} });
  });
  it("round-trips profile removal and edits with the displayed revision and environment", async () => {
    const response = await PATCH(
      request({ revision: 7, profile: { summary: "Edited", kpis: [], glossary: [] } }),
    );
    expect(response.status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(
      "environment",
      { summary: "Edited", kpis: [], glossary: [] },
      "member",
      draftId,
      7,
    );
    expect(await response.json()).toMatchObject({ revision: 8, profile: { summary: "Edited" } });
  });
  it("refuses an archived draft up front", async () => {
    mocks.load.mockResolvedValue({ archived: true });
    const response = await PATCH(request({ revision: 7, profile: { summary: "Edited" } }));
    expect(response.status).toBe(409);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("refuses stale revisions without silently reapplying edits", async () => {
    mocks.save.mockRejectedValue(new SemanticDraftConflictError());
    expect((await PATCH(request({ revision: 1, profile: {} }))).status).toBe(409);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
  it("requires explicit draft selection and a valid bounded profile", async () => {
    expect((await PATCH(request({ revision: 1, profile: {} }, ""))).status).toBe(400);
    expect(
      (await PATCH(request({ revision: 1, profile: { summary: "x".repeat(4001) } }))).status,
    ).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("enforces same-origin, sign-in and role checks before accessing data", async () => {
    mocks.origin.mockReturnValue(false);
    expect((await PATCH(request({}))).status).toBe(403);
    mocks.origin.mockReturnValue(true);
    mocks.context.mockResolvedValue(null);
    expect((await PATCH(request({}))).status).toBe(401);
    mocks.context.mockResolvedValue({ membership: { role: "analyst" } });
    expect((await PATCH(request({}))).status).toBe(403);
    expect(mocks.active).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});
