import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
  loadOrCreateDraft: vi.fn(),
  publishGates: vi.fn(),
  eligibility: vi.fn(),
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

import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
import { GET } from "./route";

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
const revision = "b".repeat(64);
const passing = ["protocol", "schema", "copy", "execution", "discovery"].map((gate) => ({
  gate,
  ok: true,
  issues: [],
}));

function request(method: string, body?: unknown) {
  return new Request("https://cloud.hypequery.com/api/semantic-draft/publish", {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-hypequery-draft-id": "11111111-1111-4111-8111-111111111111",
      Origin: "https://cloud.hypequery.com",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("semantic draft check route", () => {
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
      project: { id: "project-id", currentRevision: revision },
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
    mocks.publishGates.mockResolvedValue({ gates: passing, bundle: null });
  });

  it("dry-runs all five gates", async () => {
    const response = await GET(request("GET"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      heldMeasures: [],
      gates: passing,
      draftIdentity,
      expectedRevision: revision,
      canPublish: true,
    });
  });

  it("refuses an archived draft before running any gate, and never claims the project", async () => {
    mocks.loadOrCreateDraft.mockResolvedValue({
      ...(await mocks.loadOrCreateDraft()),
      archived: true,
    });
    const response = await GET(request("GET"));
    expect(response.status).toBe(409);
    expect(mocks.publishGates).not.toHaveBeenCalled();
    expect(mocks.loadOrCreateDraft.mock.calls.at(-1)?.[3]).toEqual({ claim: false });
  });

  it("reuses stored measure checks unless Check again asks for a fresh run", async () => {
    await GET(request("GET"));
    expect(mocks.publishGates.mock.calls[0]![5]).toEqual({ fresh: false });
    const fresh = new Request("https://cloud.hypequery.com/api/semantic-draft/publish?fresh=1", {
      method: "GET",
      headers: request("GET").headers,
    });
    await GET(fresh);
    expect(mocks.publishGates.mock.calls[1]![5]).toEqual({ fresh: true });
  });

  it("requires a role that may activate releases", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "organization-id" },
      membership: { role: "analyst" },
    });
    expect((await GET(request("GET"))).status).toBe(403);
  });

  it("rejects cross-origin checks before reading the session", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);
    expect((await GET(request("GET"))).status).toBe(403);
    expect(
      (await GET(new Request("https://x.test", { headers: { "sec-fetch-site": "cross-site" } })))
        .status,
    ).toBe(403);
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
  });
});
