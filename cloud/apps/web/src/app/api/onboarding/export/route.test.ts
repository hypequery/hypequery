vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({ readDraftLedger: async () => [] }));
vi.mock("@/lib/semantic-draft/eligibility/publication-eligibility", () => ({
  publicationEligibility: (draft: { contract: unknown }) => ({
    contract: draft.contract,
    held: [],
  }),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  preference: vi.fn(),
  managedBy: vi.fn(),
  draft: vi.fn(),
  identity: vi.fn(),
  gates: vi.fn(),
  publication: vi.fn(),
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.authorize,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
  draftErrorResponse: () => Response.json({}, { status: 500 }),
}));
vi.mock("@/lib/onboarding/preference-store", () => ({
  readOnboardingPreference: mocks.preference,
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  readDraft: mocks.draft,
  readManagedBy: mocks.managedBy,
}));
vi.mock("@/lib/semantic-draft/publish/publish", () => ({
  draftIdentityOf: mocks.identity,
  publishGates: mocks.gates,
}));
vi.mock("@/lib/deployments/export", () => ({ exportCloudPublication: mocks.publication }));
import { POST } from "./route";
const identity = "a".repeat(64);
const draft = {
  revision: 3,
  archived: false,
  contract: { datasets: [] },
  schema: {},
  businessProfile: { glossary: [{ term: "active customer", meaning: "Ordered in 30 days" }] },
};
const request = () =>
  new Request("https://cloud.hypequery.com/api/onboarding/export", {
    method: "POST",
    body: JSON.stringify({ expectedRevision: 3, expectedIdentity: identity }),
  });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.authorize.mockResolvedValue({
    target: {
      project: { id: "env", currentRevision: null },
      target: { project: "acme:analytics", environment: "production" },
    },
    draftId: "draft",
    userId: "user",
  });
  mocks.preference.mockResolvedValue({ deployment: "code", startingPoint: "assisted" });
  mocks.managedBy.mockResolvedValue(null);
  mocks.draft.mockResolvedValue(draft);
  mocks.identity.mockReturnValue(identity);
  mocks.gates.mockResolvedValue({ gates: [{ gate: "execution", ok: true, issues: [] }] });
  mocks.publication.mockReturnValue({ source: "export const cloud = {};", identity });
});
describe("assisted code export", () => {
  it("exports the validated persisted revision without publishing or claiming ownership", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mocks.gates).toHaveBeenCalledWith(
      expect.anything(),
      draft.contract,
      draft.schema,
      "user",
      undefined,
      { businessProfile: draft.businessProfile },
    );
    expect(mocks.publication).toHaveBeenCalledWith(draft.contract, draft.businessProfile);
    expect(await response.json()).toMatchObject({
      revision: 3,
      identity,
      target: { project: "acme:analytics" },
    });
  });
  it("refuses stale reviewed revisions before running probes", async () => {
    mocks.draft.mockResolvedValue({ ...draft, revision: 4 });
    expect((await POST(request())).status).toBe(409);
    expect(mocks.gates).not.toHaveBeenCalled();
  });
  it("refuses an edit racing the validation run", async () => {
    mocks.draft.mockResolvedValueOnce(draft).mockResolvedValueOnce({ ...draft, revision: 4 });
    expect((await POST(request())).status).toBe(409);
    expect(mocks.publication).not.toHaveBeenCalled();
  });
  it("does not export a model whose queries fail validation", async () => {
    mocks.gates.mockResolvedValue({ gates: [{ gate: "execution", ok: false, issues: [] }] });
    expect((await POST(request())).status).toBe(422);
    expect(mocks.publication).not.toHaveBeenCalled();
  });
  it("cannot unlock an owned project through export", async () => {
    mocks.managedBy.mockResolvedValue("chat");
    expect((await POST(request())).status).toBe(409);
    expect(mocks.gates).not.toHaveBeenCalled();
  });
  it("uses the same mutation authorization as model editing", async () => {
    mocks.authorize.mockResolvedValue({ response: Response.json({}, { status: 403 }) });
    expect((await POST(request())).status).toBe(403);
    expect(mocks.preference).not.toHaveBeenCalled();
  });
});
