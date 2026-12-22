import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  origin: vi.fn(),
  target: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.origin }));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.load,
  saveSetupAnswers: mocks.save,
  SemanticDraftConflictError: class extends Error {},
  SemanticDraftNotFoundError: class extends Error {},
  SemanticDraftReadOnlyError: class extends Error {},
  SemanticDraftConnectionError: class extends Error {},
}));
import {
  SemanticDraftConflictError,
  SemanticDraftNotFoundError,
} from "@/lib/semantic-draft/draft/store";
import { PATCH } from "./route";
const draftId = "12345678-1234-1234-1234-123456789abc";
const answers = {
  description: "Subscription software",
  audiences: ["agents"],
  tables: ["orders"],
  priorityMetrics: "MRR",
  anchor: { metric: "MRR", value: "42000 USD", period: "September 2026", source: "Stripe" },
};
const request = (body: unknown = { revision: 7, answers }, draft = draftId) =>
  new Request(`https://cloud.example/api/semantic-draft/setup${draft ? `?draft=${draft}` : ""}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.origin.mockReturnValue(true);
  mocks.context.mockResolvedValue({
    organization: { id: "org" },
    membership: { role: "admin" },
    session: { user: { id: "member" } },
  });
  mocks.target.mockResolvedValue({ project: { id: "environment" } });
  mocks.load.mockResolvedValue({
    revision: 7,
    archived: false,
    schema: {
      tables: [
        { name: "orders", supported: true, columns: [], comment: "" },
        { name: "unsupported table", supported: false, columns: [] },
      ],
    },
  });
});
describe("setup context persistence", () => {
  it("saves all fields together in the authorized environment and selected draft", async () => {
    const response = await PATCH(request());
    expect(response.status).toBe(200);
    expect(mocks.load).toHaveBeenCalledWith({ project: { id: "environment" } }, "member", draftId);
    expect(mocks.save).toHaveBeenCalledWith("environment", draftId, 7, "member", answers);
    expect(await response.json()).toEqual({ revision: 8, answers });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
  it("refuses unknown and unsupported tables instead of silently persisting them", async () => {
    for (const table of ["unknown", "unsupported table"])
      expect(
        (await PATCH(request({ revision: 7, answers: { ...answers, tables: [table] } }))).status,
      ).toBe(409);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("rejects stale revisions, archived drafts and store CAS races", async () => {
    expect((await PATCH(request({ revision: 6, answers }))).status).toBe(409);
    mocks.load.mockResolvedValueOnce({ revision: 7, archived: true });
    expect((await PATCH(request())).status).toBe(409);
    expect(mocks.save).not.toHaveBeenCalled();
    mocks.save.mockRejectedValue(new SemanticDraftConflictError());
    expect((await PATCH(request())).status).toBe(409);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
  it("cannot fall back to a draft in another organization or environment", async () => {
    mocks.load.mockRejectedValue(new SemanticDraftNotFoundError());
    expect((await PATCH(request())).status).toBe(404);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("checks origin, authentication and role before loading customer answers", async () => {
    mocks.origin.mockReturnValue(false);
    expect((await PATCH(request())).status).toBe(403);
    mocks.origin.mockReturnValue(true);
    mocks.context.mockResolvedValue(null);
    expect((await PATCH(request())).status).toBe(401);
    mocks.context.mockResolvedValue({ membership: { role: "analyst" } });
    expect((await PATCH(request())).status).toBe(403);
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it("rejects malformed, unbounded, unknown fields and missing draft selections", async () => {
    for (const invalid of [
      { ...answers, description: "x".repeat(8001) },
      { ...answers, anchor: { value: 42 } },
      { ...answers, audiences: ["anyone"] },
      { ...answers, organizationId: "other" },
    ])
      expect((await PATCH(request({ revision: 7, answers: invalid }))).status).toBe(400);
    expect((await PATCH(request(undefined, ""))).status).toBe(400);
    expect((await PATCH(request(undefined, "invalid"))).status).toBe(400);
    expect(mocks.load).not.toHaveBeenCalled();
  });
});
