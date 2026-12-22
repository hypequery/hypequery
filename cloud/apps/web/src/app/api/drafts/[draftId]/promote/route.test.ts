import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
  draftRows: vi.fn(),
  activate: vi.fn(),
  readVerified: vi.fn(),
  markLive: vi.fn(),
  versionForActivation: vi.fn(),
  readDraft: vi.fn(),
  eligibility: vi.fn(),
  codeChecks: vi.fn(),
  liveState: vi.fn(),
  current: vi.fn(),
  promotionCompleted: vi.fn(),
}));

vi.mock("@/lib/deployments/code-draft-check-store", () => ({
  ensureCodeDraftChecks: mocks.codeChecks,
}));

vi.mock("@/lib/control-plane/deployment-guard-store", () => ({
  readCurrentDeploymentGuardState: mocks.liveState,
}));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({
  readDraftLedger: async () => [],
  readDraftLedgerStatus: async () => ({}),
}));
vi.mock("@/lib/semantic-draft/eligibility/publication-eligibility", () => ({
  publicationEligibility: mocks.eligibility,
}));
vi.mock("@/lib/semantic-draft/draft/store", async (original) => ({
  ...(await original<typeof import("@/lib/semantic-draft/draft/store")>()),
  readDraft: mocks.readDraft,
}));

vi.mock("@/lib/control-plane/active-contract", () => ({
  readPublishedDeploymentContract: async () => null,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/db", () => {
  const chain: Record<string, unknown> = {};
  for (const method of ["from", "innerJoin", "where"]) chain[method] = () => chain;
  chain.limit = () => mocks.draftRows();
  return { db: { select: () => chain } };
});
vi.mock("@/lib/control-plane/postgres", () => ({
  readVerifiedStoredDeploymentRelease: mocks.readVerified,
  postgresDeploymentActivationRegistry: { activate: mocks.activate, current: mocks.current },
  draftPromotionCompleted: mocks.promotionCompleted,
}));
vi.mock("@/lib/control-plane/deployment-operations", () => ({
  markDeploymentOperationLive: mocks.markLive,
}));

vi.mock("@/lib/deployments/versions", () => ({
  versionForActivation: mocks.versionForActivation,
}));

import { POST } from "./route";
import { currentDraftPromotion } from "@/lib/control-plane/drafts";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
const validContract = prepareProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      description: "Orders",
      tenant: { kind: "not-required" },
      dimensions: [],
      filters: [],
      relationships: [],
      measures: [
        {
          name: "revenue",
          aggregation: "sum",
          field: "amount",
          filters: [],
          label: "Revenue",
          description: "Revenue",
        },
      ],
    },
  ],
}).contract;
const working = {
  revision: 9,
  archived: false,
  contract: validContract,
  schema: { database: "default", tables: [], truncated: false },
  onboardingResolutions: [],
};

const reviewed = "a".repeat(64);
const revision = "b".repeat(64);
const draft = {
  latestReleaseIdentity: reviewed,
  baseRevision: revision,
  project: "acme:analytics",
};

const promote = (body: unknown = { releaseIdentity: reviewed, expectedRevision: revision }) =>
  POST(
    new Request("https://cloud.hypequery.com/api/drafts/d/promote", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://cloud.hypequery.com" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ draftId: "d" }) },
  );

describe("draft promote route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.liveState.mockResolvedValue({ cloudAuthored: false, releaseIdentity: null });
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "organization-id" },
      membership: { role: "owner" },
    });
    mocks.draftRows.mockResolvedValue([draft]);
    mocks.readVerified.mockResolvedValue(null);
    mocks.eligibility.mockReturnValue({
      contract: validContract,
      held: [],
      ready: [],
      blockingReasons: [],
    });
    mocks.markLive.mockResolvedValue(undefined);
    mocks.versionForActivation.mockResolvedValue({ number: 1, label: "v1" });
    mocks.activate.mockResolvedValue({ status: "activated", activation: { revision: "r2" } });
    mocks.current.mockResolvedValue(undefined);
    mocks.promotionCompleted.mockResolvedValue(false);
  });

  it("rejects an empty saved model before activating a release", async () => {
    mocks.readVerified.mockResolvedValue({ bundle: { manifest: {}, contract: { datasets: [] } } });
    const response = await promote();
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("Add a dataset before publishing.");
    expect(mocks.activate).not.toHaveBeenCalled();
  });
  it("activates exactly the reviewed release against its project", async () => {
    const response = await promote();
    expect(response.status).toBe(201);
    expect(mocks.activate).toHaveBeenCalledWith({
      target: { project: "acme:analytics", environment: "production" },
      releaseIdentity: reviewed,
      expectedRevision: revision,
    });
  });

  it("runs the number checks on a code draft and refuses a J1 failure before activating", async () => {
    const code = { ...draft, source: "code", projectId: "project" };
    mocks.draftRows.mockResolvedValue([code]);
    mocks.readVerified.mockResolvedValue({
      projectId: "project",
      bundle: { manifest: {}, contract: validContract },
    });
    const failure = {
      dataset: "orders",
      measure: "revenue",
      check: "J1",
      relationship: "customer",
      reason: "Joining customer changes its total, so rows are counted more than once.",
    };
    const report = {
      releaseIdentity: reviewed,
      checkedAt: "2026-11-02T12:00:00.000Z",
      status: "checked",
      unverified: [],
    };
    mocks.codeChecks.mockResolvedValue({ ...report, failures: [failure], passed: 0 });
    const refused = await promote();
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({
      error:
        "1 measure fails hypequery's number checks. Fix it in code and deploy to this draft again.",
      failures: [failure],
    });
    expect(mocks.codeChecks).toHaveBeenCalledWith({
      target: { project: "acme:analytics", environment: "production" },
      projectId: "project",
      releaseIdentity: reviewed,
      contract: validContract,
    });
    expect(mocks.activate).not.toHaveBeenCalled();

    mocks.codeChecks.mockResolvedValue({ ...report, failures: [], passed: 1 });
    expect((await promote()).status).toBe(201);
    expect(mocks.activate).toHaveBeenCalledTimes(1);
  });

  it("asks before a code draft replaces a live model built in the app (decision 0020 §5)", async () => {
    mocks.draftRows.mockResolvedValue([{ ...draft, source: "code", projectId: "project" }]);
    mocks.readVerified.mockResolvedValue({
      projectId: "project",
      bundle: { manifest: {}, contract: validContract },
    });
    mocks.codeChecks.mockResolvedValue({
      releaseIdentity: reviewed,
      checkedAt: "2026-11-02T12:00:00.000Z",
      status: "checked",
      unverified: [],
      failures: [],
      passed: 1,
    });
    mocks.liveState.mockResolvedValue({ cloudAuthored: true, releaseIdentity: "f".repeat(64) });

    const refused = await promote();
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ ownershipChange: true });
    expect(mocks.activate).not.toHaveBeenCalled();

    expect(
      (
        await promote({
          releaseIdentity: reviewed,
          expectedRevision: revision,
          takeOwnership: true,
        })
      ).status,
    ).toBe(201);
    expect(mocks.activate).toHaveBeenCalledTimes(1);
  });

  it("still reports a committed publication when the version lookup fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.versionForActivation.mockRejectedValue(new Error("lookup failed"));
    const response = await promote();
    expect(response.status).toBe(201);
    expect((await response.json()).activation).toEqual({ revision: "r2" });
  });

  it("refuses a previously saved release containing a measure later held by onboarding decisions", async () => {
    mocks.draftRows.mockResolvedValue([{ ...draft, source: "chat", projectId: "project" }]);
    mocks.readDraft.mockResolvedValue({
      revision: 9,
      archived: false,
      onboardingResolutions: [{ issueId: "statuses:orders:status", table: "orders", hold: true }],
    });
    mocks.readVerified.mockResolvedValue({
      bundle: {
        manifest: {},
        contract: {
          datasets: [{ name: "orders", source: "orders", measures: [{ name: "revenue" }] }],
        },
      },
    });
    mocks.eligibility.mockReturnValue({
      contract: null,
      held: [{ dataset: "orders", measure: "revenue" }],
      blockingReasons: [],
    });
    const response = await promote({
      releaseIdentity: reviewed,
      expectedRevision: revision,
      expectedWorkingRevision: 9,
    });
    expect(response.status).toBe(422);
    expect(mocks.activate).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({
      error:
        "This release contains held measures or is not the current verified subset. Publish again to check what's ready.",
    });
  });

  it("requires the checked working revision for chat publication and binds the exact proof schema", async () => {
    mocks.draftRows.mockResolvedValue([{ ...draft, source: "chat", projectId: "project" }]);
    mocks.readDraft.mockResolvedValue(working);
    mocks.readVerified.mockResolvedValue({ bundle: { manifest: {}, contract: validContract } });
    expect((await promote()).status).toBe(409);
    expect(
      (
        await promote({
          releaseIdentity: reviewed,
          expectedRevision: revision,
          expectedWorkingRevision: 8,
        })
      ).status,
    ).toBe(409);
    mocks.activate.mockImplementation(async () => {
      expect(currentDraftPromotion()).toMatchObject({
        expectedWorkingRevision: 9,
        expectedWorkingSchema: working.schema,
      });
      return { status: "activated", activation: { revision: "r2" } };
    });
    expect(
      (
        await promote({
          releaseIdentity: reviewed,
          expectedRevision: revision,
          expectedWorkingRevision: 9,
        })
      ).status,
    ).toBe(201);
  });

  it("rejects a staged full model when the current eligible subset is smaller", async () => {
    mocks.draftRows.mockResolvedValue([{ ...draft, source: "chat", projectId: "project" }]);
    mocks.readDraft.mockResolvedValue(working);
    mocks.readVerified.mockResolvedValue({ bundle: { manifest: {}, contract: validContract } });
    mocks.eligibility.mockReturnValue({
      contract: { ...validContract, datasets: [] },
      held: [{ measure: "revenue" }],
      blockingReasons: [],
    });
    expect(
      (
        await promote({
          releaseIdentity: reviewed,
          expectedRevision: revision,
          expectedWorkingRevision: 9,
        })
      ).status,
    ).toBe(422);
    expect(mocks.activate).not.toHaveBeenCalled();
  });

  it("allows a Developer to publish", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "organization-id" },
      membership: { role: "member" },
      session: { user: { id: "developer-id" } },
    });
    expect((await promote()).status).toBe(201);
  });

  it("refuses an old draft even when the caller supplies the latest live revision", async () => {
    mocks.draftRows.mockResolvedValue([{ ...draft, baseRevision: "c".repeat(64) }]);
    expect((await promote()).status).toBe(409);
    expect(mocks.activate).not.toHaveBeenCalled();
  });

  it("answers a retry of a promotion that already committed as already active", async () => {
    const published = {
      revision: "c".repeat(64),
      releaseIdentity: reviewed,
      previousRevision: revision,
    };
    mocks.draftRows.mockResolvedValue([{ ...draft, baseRevision: published.revision }]);
    mocks.current.mockResolvedValue(published);
    mocks.promotionCompleted.mockResolvedValue(true);
    const response = await promote();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "already-active" });
    expect(mocks.promotionCompleted).toHaveBeenCalledWith({
      draftId: "d",
      releaseIdentity: reviewed,
      current: published,
      previousRevision: revision,
    });
    expect(mocks.activate).not.toHaveBeenCalled();
  });

  it("returns 404 for a draft outside the organisation", async () => {
    mocks.draftRows.mockResolvedValue([]);
    expect((await promote()).status).toBe(404);
    expect(mocks.activate).not.toHaveBeenCalled();
  });

  it("returns 409 when the draft was saved again since the review", async () => {
    mocks.draftRows.mockResolvedValue([{ ...draft, latestReleaseIdentity: "c".repeat(64) }]);
    expect((await promote()).status).toBe(409);
    expect(mocks.activate).not.toHaveBeenCalled();
  });

  it("returns 409 on a stale expected revision", async () => {
    mocks.activate.mockResolvedValue({ status: "conflict", current: { revision: "r9" } });
    expect((await promote()).status).toBe(409);
  });

  it("requires an activating role and a same-origin request", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "organization-id" },
      membership: { role: "analyst" },
    });
    expect((await promote()).status).toBe(403);
    mocks.isSameOriginRequest.mockReturnValue(false);
    expect((await promote()).status).toBe(403);
    expect(mocks.activate).not.toHaveBeenCalled();
  });

  it("rejects a malformed body", async () => {
    expect((await promote({ releaseIdentity: "x" })).status).toBe(400);
  });
});
