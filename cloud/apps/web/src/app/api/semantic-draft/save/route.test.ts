import { DeploymentIntakeError } from "@hypequery/deployment";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
  loadOrCreateDraft: vi.fn(),
  publishGates: vi.fn(),
  storeDraftRelease: vi.fn(),
  select: vi.fn(),
  update: vi.fn(),
  eligibility: vi.fn(),
  current: undefined as { result?: unknown } | undefined,
}));

vi.mock("@/lib/control-plane/active-contract", () => ({
  readPublishedDeploymentContract: async () => undefined,
}));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({ readDraftLedger: async () => [] }));
vi.mock("@/lib/semantic-draft/eligibility/publication-eligibility", () => ({
  publicationEligibility: mocks.eligibility,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.loadOrCreateDraft,
  SemanticDraftConnectionError: class extends Error {},
  SemanticDraftConflictError: class extends Error {},
  SemanticDraftNotFoundError: class extends Error {},
}));
vi.mock("@/lib/clickhouse/test-connection", () => ({
  ClickHouseConnectionError: class extends Error {},
}));
vi.mock("@/lib/semantic-draft/publish/publish", async () => {
  const { prepareProtocolDeploymentContract } = await import("@hypequery/protocol");
  return {
    draftIdentityOf: (contract: unknown) => prepareProtocolDeploymentContract(contract).identity,
    publishGates: mocks.publishGates,
  };
});
vi.mock("@/lib/control-plane/drafts", () => ({
  storeDraftRelease: mocks.storeDraftRelease,
  draftStagingUrl: (project: string, id: string) =>
    `https://cloud.hypequery.com/api/gateway/${encodeURIComponent(project)}/draft/${id}`,
  withDraftSubmission: (submission: { result?: unknown }, callback: () => unknown) => {
    mocks.current = submission;
    return callback();
  },
}));
vi.mock("@/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: mocks.select }) }) }),
    update: () => ({ set: () => ({ where: mocks.update }) }),
  },
}));

import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
import { POST } from "./route";

const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      description: "Every paid order.",
      source: "orders",
      tenant: { kind: "not-required" },
      dimensions: [],
      measures: [],
      filters: [],
      relationships: [],
    },
  ],
};
const draftIdentity = prepareProtocolDeploymentContract(contract).identity;
const draftId = "11111111-1111-4111-8111-111111111111";
const passing = ["protocol", "schema", "copy", "execution", "discovery"].map((gate) => ({
  gate,
  ok: true,
  issues: [],
}));

const save = (body: unknown = { expectedDraftIdentity: draftIdentity }) =>
  POST(
    new Request("https://cloud.hypequery.com/api/semantic-draft/save", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-hypequery-draft-id": "11111111-1111-4111-8111-111111111111",
        Origin: "https://cloud.hypequery.com",
      },
      body: JSON.stringify(body),
    }),
  );

describe("semantic draft save route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eligibility.mockImplementation((draft) => ({ contract: draft.contract, held: [] }));
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "organization-id" },
      membership: { role: "owner" },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: { id: "project-id", currentRevision: "b".repeat(64) },
      target: { project: "acme:analytics", environment: "production" },
    });
    mocks.loadOrCreateDraft.mockResolvedValue({
      projectId: "project-id",
      deploymentDraftId: "11111111-1111-4111-8111-111111111111",
      name: "orders-v2",
      createdByUserId: "user-id",
      revision: 1,
      contract,
      schema: { database: "analytics", tables: [], truncated: false },
    });
    mocks.publishGates.mockResolvedValue({
      gates: passing,
      bundle: { releaseIdentity: "c".repeat(64) },
    });
    mocks.select.mockResolvedValue([]);
    mocks.update.mockResolvedValue(undefined);
    mocks.storeDraftRelease.mockImplementation(async (input: { draftName: string }) => {
      mocks.current!.result = { project: "acme:analytics", draftId, name: input.draftName };
      return "accepted";
    });
  });

  it("saves only the explicitly selected named draft, without relinking the environment", async () => {
    const response = await save();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ draftId, name: "orders-v2" });
    expect(mocks.storeDraftRelease).toHaveBeenCalledWith(
      expect.objectContaining({
        draftId,
        draftName: "orders-v2",
        source: "chat",
        releaseIdentity: "c".repeat(64),
      }),
    );
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("does not overwrite a partial staging pointer with an unverified full model", async () => {
    mocks.eligibility.mockReturnValue({
      contract: null,
      held: [{ dataset: "orders", measure: "revenue" }],
    });
    expect((await save()).status).toBe(422);
    expect(mocks.storeDraftRelease).not.toHaveBeenCalled();
  });

  it("returns failing gates and stores nothing", async () => {
    const gates = passing.map((g) => ({ ...g, ok: false }));
    mocks.publishGates.mockResolvedValue({ gates, bundle: null });
    expect((await save()).status).toBe(422);
    expect(mocks.storeDraftRelease).not.toHaveBeenCalled();
  });

  it("refuses edits made since the review", async () => {
    expect((await save({ expectedDraftIdentity: "d".repeat(64) })).status).toBe(409);
    expect(mocks.storeDraftRelease).not.toHaveBeenCalled();
  });

  it("does not retry into another draft after deletion or source conflicts", async () => {
    mocks.storeDraftRelease.mockRejectedValueOnce(
      new DeploymentIntakeError("HQ_INTAKE_CONFLICT", "The draft was deleted."),
    );
    expect((await save()).status).toBe(409);
    expect(mocks.storeDraftRelease).toHaveBeenCalledTimes(1);
  });

  it("requires explicit draft selection", async () => {
    const response = await POST(
      new Request("https://cloud.hypequery.com/api/semantic-draft/save", {
        method: "POST",
        headers: { Origin: "https://cloud.hypequery.com", "content-type": "application/json" },
        body: JSON.stringify({ expectedDraftIdentity: draftIdentity }),
      }),
    );
    expect(response.status).toBe(400);
    expect(mocks.storeDraftRelease).not.toHaveBeenCalled();
  });

  it("refuses Analyst writes", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "organization-id" },
      membership: { role: "analyst" },
    });
    expect((await save()).status).toBe(403);
  });
});
