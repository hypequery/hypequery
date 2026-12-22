import { validateProtocolDeploymentContract } from "@hypequery/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { onboardingIssues } from "@/lib/semantic-draft/issues/issues";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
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
  saveOnboardingAnswers: mocks.save,
  SemanticDraftConflictError: class extends Error {},
  SemanticDraftNotFoundError: class extends Error {},
  SemanticDraftReadOnlyError: class extends Error {},
  SemanticDraftConnectionError: class extends Error {},
}));
import { SemanticDraftConflictError } from "@/lib/semantic-draft/draft/store";
import { POST } from "./route";
const draftId = "12345678-1234-1234-1234-123456789abc";
const contract = validateProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      dimensions: [],
      measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
      filters: [],
      relationships: [],
    },
  ],
});
const schema: DiscoveredSchema = {
  database: "analytics",
  truncated: false,
  tables: [],
  analysis: {
    queries: 0,
    elapsedMs: 0,
    checkedTables: [],
    skippedTables: [],
    findings: [
      {
        id: "versioned:orders",
        table: "orders",
        kind: "versioned",
        finding: "Versions remain",
        evidence: "metadata",
        proposedDefault: "Hold totals",
        effect: "Can double count",
      },
      {
        id: "grain:orders",
        table: "orders",
        kind: "grain",
        finding: "Duplicate keys",
        evidence: "sample",
        proposedDefault: "Hold totals",
        effect: "Can count changes",
      },
    ],
  },
};
const answers = onboardingIssues(schema, contract).map((issue) => ({
  issueId: issue.id,
  fingerprint: issue.fingerprint,
  answer: "later",
}));
const request = (body: unknown = { revision: 7, answers }, draft = draftId) =>
  new Request(`https://cloud.example/api/semantic-draft/issues${draft ? `?draft=${draft}` : ""}`, {
    method: "POST",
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
    contract,
    schema,
    archived: false,
    onboardingResolutions: [],
  });
});
describe("onboarding issue batch API", () => {
  it("stores the entire batch in one revision CAS and returns one recompute request", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledWith(
      "environment",
      draftId,
      7,
      "member",
      contract,
      expect.arrayContaining([
        expect.objectContaining({ issueId: "versioned:orders", kind: "assumption", hold: true }),
        expect.objectContaining({ issueId: "grain:orders", kind: "assumption", hold: true }),
      ]),
    );
    const body = await response.json();
    expect(body.revision).toBe(8);
    expect(body.request).toMatch(/Recompute the draft once/);
  });
  it("removes rejected measures and stores their durable hold in the same write", async () => {
    const response = await POST(
      request({
        revision: 7,
        answers: [{ ...answers[0], answer: "reject", alternative: "remove" }],
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.save.mock.calls[0]![4].datasets[0].measures).toEqual([]);
    expect(mocks.save.mock.calls[0]![5][0]).toMatchObject({ hold: true, kind: "decision" });
  });
  it("refuses stale revisions, changed findings and archive without writing anything", async () => {
    expect((await POST(request({ revision: 6, answers }))).status).toBe(409);
    expect(
      (await POST(request({ revision: 7, answers: [{ ...answers[0], fingerprint: "old" }] })))
        .status,
    ).toBe(409);
    mocks.load.mockResolvedValue({ revision: 7, archived: true });
    expect((await POST(request())).status).toBe(409);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("surfaces a store CAS race as conflict and never retries against a newer revision", async () => {
    mocks.save.mockRejectedValue(new SemanticDraftConflictError());
    expect((await POST(request())).status).toBe(409);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });
  it("rejects empty batches, malformed alternatives, invalid draft IDs and missing selection", async () => {
    expect((await POST(request({ revision: 7, answers: [] }))).status).toBe(400);
    expect(
      (
        await POST(
          request({
            revision: 7,
            answers: [{ ...answers[0], answer: "reject", alternative: "custom" }],
          }),
        )
      ).status,
    ).toBe(400);
    expect((await POST(request(undefined, "invalid"))).status).toBe(400);
    expect((await POST(request(undefined, ""))).status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("enforces same-origin, authentication and role checks before reading the draft", async () => {
    mocks.origin.mockReturnValue(false);
    expect((await POST(request())).status).toBe(403);
    mocks.origin.mockReturnValue(true);
    mocks.context.mockResolvedValue(null);
    expect((await POST(request())).status).toBe(401);
    mocks.context.mockResolvedValue({ membership: { role: "analyst" } });
    expect((await POST(request())).status).toBe(403);
    expect(mocks.load).not.toHaveBeenCalled();
  });
});
