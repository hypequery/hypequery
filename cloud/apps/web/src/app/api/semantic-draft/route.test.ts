vi.mock("@/lib/customer-access/shared-datasets-store", () => ({
  readSharedDatasets: async () => ({
    orders: { column: "tenant_id", by: "someone", at: "2026-01-01" },
  }),
}));
vi.mock("@/lib/onboarding/preference-store", () => ({
  readOnboardingPreference: async () => ({ deployment: "ui", startingPoint: "assisted" }),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
  readDraft: vi.fn(),
  loadOrCreateDraft: vi.fn(),
  startFromLive: vi.fn(),
  rescanSchema: vi.fn(),
  saveDraftContract: vi.fn(),
  readActiveDeploymentContract: vi.fn(),
  resetDataModel: vi.fn(),
  firstPublishDraftRefusal: vi.fn(),
}));

vi.mock("@/lib/deployments/first-publish", () => ({
  firstPublishDraftRefusal: mocks.firstPublishDraftRefusal,
}));

vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({ readDraftLedger: async () => [] }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.readActiveDeploymentContract,
}));
vi.mock("@/lib/semantic-draft/publish/publish", async () => {
  const { prepareProtocolDeploymentContract } = await import("@hypequery/protocol");
  return {
    draftIdentityOf: (contract: unknown) => {
      try {
        return prepareProtocolDeploymentContract(contract).identity;
      } catch {
        return null;
      }
    },
  };
});
vi.mock("@/lib/clickhouse/test-connection", () => ({
  ClickHouseConnectionError: class extends Error {},
}));
vi.mock("@/lib/semantic-draft/draft/store", () => {
  return {
    resetDataModel: mocks.resetDataModel,
    readDraft: mocks.readDraft,
    loadOrCreateDraft: mocks.loadOrCreateDraft,
    startFromLive: mocks.startFromLive,
    rescanSchema: mocks.rescanSchema,
    saveDraftContract: mocks.saveDraftContract,
    SemanticDraftConnectionError: class extends Error {},
    SemanticDraftConflictError: class extends Error {},
    SemanticDraftNotFoundError: class extends Error {},
    SemanticDraftReadOnlyError: class extends Error {},
    readManagedBy: async () => null,
    readSavedBaseline: async () => ({
      contract: { kind: "hypequery-deployment", version: 2, datasets: [] },
      saved: false,
    }),
  };
});

import { DELETE, GET, PATCH, POST } from "./route";

const schema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "orders",
      comment: "",
      supported: true,
      columns: [{ name: "status", type: "String", comment: "", supported: true }],
    },
  ],
};
const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      description: "Every paid order.",
      source: "orders",
      tenant: { kind: "not-required" },
      dimensions: [
        {
          name: "status",
          type: "string",
          source: { kind: "column", column: "status" },
          filterable: true,
          groupable: true,
          label: "Status",
          description: "Where the order is.",
        },
      ],
      measures: [],
      filters: [],
      relationships: [],
      endpoint: {
        access: { kind: "authenticated", roles: [], scopes: [] },
        tenant: { kind: "not-required" },
      },
    },
  ],
};

function request(method: string, body?: unknown) {
  return new Request("https://cloud.hypequery.com/api/semantic-draft", {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-hypequery-draft-id": "11111111-1111-4111-8111-111111111111",
      Origin: "https://cloud.hypequery.com",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("semantic draft route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "organization-id", slug: "acme" },
      membership: { role: "admin" },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: { id: "project-id" },
      target: { project: "acme:analytics", environment: "production" },
    });
    mocks.readActiveDeploymentContract.mockResolvedValue(undefined);
    mocks.startFromLive.mockResolvedValue({
      contract,
      schema,
      deploymentDraftId: "11111111-1111-4111-8111-111111111111",
      name: "new-draft",
      revision: 1,
    });
    mocks.readDraft.mockResolvedValue({ contract, schema });
    mocks.loadOrCreateDraft.mockResolvedValue({
      projectId: "project-id",
      deploymentDraftId: "11111111-1111-4111-8111-111111111111",
      name: "orders-v2",
      createdByUserId: "user-id",
      revision: 1,
      contract,
      schema,
    });
  });

  it("returns the draft, schema, static gates and dirty state", async () => {
    const response = await GET(request("GET"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json();
    expect(body).toMatchObject({
      draft: contract,
      schema,
      dirty: true,
      draftIdentity: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(body.gates.map((gate: { gate: string }) => gate.gate)).toEqual([
      "protocol",
      "schema",
      "copy",
    ]);
    // No stored checks for this model: what's held is unknown until checks run.
    expect(body.heldMeasures).toBeUndefined();

    mocks.readActiveDeploymentContract.mockResolvedValue({ deployment: contract });
    expect((await (await GET(request("GET"))).json()).dirty).toBe(false);
  });

  it("says when only the documents differ from the live ones", async () => {
    const businessProfile = { glossary: [{ term: "Churn", meaning: "Cancelled" }] };
    const documentsChanged = async () =>
      (await (await GET(request("GET"))).json()).documentsChanged;
    mocks.readActiveDeploymentContract.mockResolvedValue({ deployment: contract });
    expect(await documentsChanged()).toBe(false);
    const draft = await mocks.loadOrCreateDraft();
    mocks.loadOrCreateDraft.mockResolvedValue({ ...draft, businessProfile });
    expect(await documentsChanged()).toBe(true);
    mocks.readActiveDeploymentContract.mockResolvedValue({
      deployment: contract,
      businessContext: { kind: "hypequery-business-context", version: 1, ...businessProfile },
    });
    expect(await documentsChanged()).toBe(false);
  });

  it("says which datasets are confirmed as shared, but not who confirmed them", async () => {
    expect((await (await GET(request("GET"))).json()).sharedDatasets).toEqual({
      orders: { column: "tenant_id" },
    });
  });

  it("applies an inline copy edit and saves it", async () => {
    const response = await PATCH(
      request("PATCH", {
        dataset: "orders",
        kind: "dimension",
        name: "status",
        label: "Order status",
        synonyms: ["state"],
      }),
    );
    expect(response.status).toBe(200);
    const saved = mocks.saveDraftContract.mock.calls[0]![1];
    expect(saved.datasets[0].dimensions[0]).toMatchObject({
      label: "Order status",
      synonyms: ["state"],
    });
    expect((await response.json()).draft).toEqual(saved);
  });

  it("returns 400 with issues for an edit that does not apply", async () => {
    const response = await PATCH(
      request("PATCH", { dataset: "orders", kind: "measure", name: "missing", label: "X" }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ issues: expect.anything() });
    expect(mocks.saveDraftContract).not.toHaveBeenCalled();
  });

  it("explains an empty description instead of failing generically", async () => {
    const response = await PATCH(
      request("PATCH", { dataset: "orders", kind: "dataset", name: "orders", description: " " }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "The description can't be empty." });
    expect(mocks.saveDraftContract).not.toHaveBeenCalled();
  });

  it("resets the data model only with the typed confirmation phrase", async () => {
    expect((await DELETE(request("DELETE"))).status).toBe(400);
    expect((await DELETE(request("DELETE", { confirmation: "reset-other-schema" }))).status).toBe(
      400,
    );
    expect(mocks.resetDataModel).not.toHaveBeenCalled();

    const response = await DELETE(request("DELETE", { confirmation: "reset-acme-schema" }));
    expect(response.status).toBe(200);
    expect(mocks.resetDataModel).toHaveBeenCalledWith("project-id");
  });

  it("starts the working copy from the live contract", async () => {
    const response = await POST(request("POST", { action: "start-from-live" }));
    expect(response.status).toBe(200);
    expect(mocks.startFromLive).toHaveBeenCalledWith(
      expect.objectContaining({ project: { id: "project-id" } }),
      "user-id",
    );
  });

  it("refuses a second working copy before the first publish", async () => {
    mocks.firstPublishDraftRefusal.mockResolvedValueOnce(
      "Publish your first version before starting another draft. Keep working in orders-v2.",
    );
    const response = await POST(request("POST", { action: "start-from-live" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "first-publish-pending" });
    expect(mocks.firstPublishDraftRefusal).toHaveBeenCalledWith(
      expect.objectContaining({ project: { id: "project-id" } }),
      "user-id",
    );
    expect(mocks.startFromLive).not.toHaveBeenCalled();
  });

  it("rescans the schema", async () => {
    const rescanned = { ...schema, tables: [] };
    mocks.rescanSchema.mockResolvedValue(rescanned);
    mocks.readDraft.mockResolvedValue({
      ...(await mocks.loadOrCreateDraft()),
      contract,
      schema: rescanned,
      revision: 3,
    });
    const response = await POST(request("POST", { action: "rescan" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ schema: rescanned, revision: 3 });
    expect(mocks.rescanSchema).toHaveBeenCalledWith(
      expect.objectContaining({ project: { id: "project-id" } }),
      "user-id",
      "11111111-1111-4111-8111-111111111111",
    );
    expect((await POST(request("POST", { action: "drop" }))).status).toBe(400);
  });

  it("returns concurrent edits and the persisted revision after discovery", async () => {
    const edited = { ...contract, datasets: [] };
    mocks.readDraft.mockResolvedValue({
      ...(await mocks.loadOrCreateDraft()),
      contract: edited,
      schema,
      revision: 4,
    });
    const response = await POST(request("POST", { action: "rescan" }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ draft: edited, revision: 4 });
  });

  it("does not recreate a draft deleted after rescanning", async () => {
    mocks.readDraft.mockResolvedValue(null);
    const response = await POST(request("POST", { action: "rescan" }));
    expect(response.status).toBe(404);
    expect(mocks.loadOrCreateDraft).toHaveBeenCalledTimes(1);
  });

  it("requires explicit selection before rescanning", async () => {
    const response = await POST(
      new Request("https://cloud.hypequery.com/api/semantic-draft", {
        method: "POST",
        headers: { Origin: "https://cloud.hypequery.com", "content-type": "application/json" },
        body: JSON.stringify({ action: "rescan" }),
      }),
    );
    expect(response.status).toBe(400);
    expect(mocks.loadOrCreateDraft).not.toHaveBeenCalled();
    expect(mocks.rescanSchema).not.toHaveBeenCalled();
  });

  it("rejects cross-origin mutations and roles without publish rights", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);
    expect((await PATCH(request("PATCH", {}))).status).toBe(403);
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "organization-id" },
      membership: { role: "analyst" },
    });
    expect((await GET(request("GET"))).status).toBe(403);
  });

  it("does not let a Developer reset other users' drafts", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "organization-id", slug: "acme" },
      membership: { role: "member" },
    });
    expect((await DELETE(request("DELETE", { confirmation: "reset-acme-schema" }))).status).toBe(
      403,
    );
    expect(mocks.resetDataModel).not.toHaveBeenCalled();
  });

  it("requires same-origin reads, by Origin or Sec-Fetch-Site", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);
    expect((await GET(request("GET"))).status).toBe(403);
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
    const browserGet = new Request("https://cloud.hypequery.com/api/semantic-draft", {
      headers: { "sec-fetch-site": "same-origin" },
    });
    expect((await GET(browserGet)).status).toBe(200);
    // Sec-Fetch-Site alone does not authorize a mutation.
    const browserPatch = new Request("https://cloud.hypequery.com/api/semantic-draft", {
      method: "PATCH",
      headers: { "sec-fetch-site": "same-origin" },
      body: "{}",
    });
    expect((await PATCH(browserPatch)).status).toBe(403);
  });
});
