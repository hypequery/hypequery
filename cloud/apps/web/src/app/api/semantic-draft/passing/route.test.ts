import { beforeEach, expect, it, vi } from "vitest";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  load: vi.fn(),
  check: vi.fn(),
  proof: vi.fn(),
  store: vi.fn(),
  shared: vi.fn(),
  submission: undefined as { result?: unknown } | undefined,
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.auth,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
  draftErrorResponse: () => Response.json({ error: "Conflict" }, { status: 409 }),
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.load,
  saveMeasureChecks: mocks.proof,
}));
vi.mock("@/lib/customer-access/shared-datasets-store", () => ({
  readSharedDatasets: mocks.shared,
}));
vi.mock("@/lib/semantic-draft/publish/partial-publish", () => ({
  partialPublishGates: mocks.check,
}));
vi.mock("@/lib/semantic-draft/publish/publish", async () => {
  const { prepareProtocolDeploymentContract } = await import("@hypequery/protocol");
  return {
    draftIdentityOf: (contract: unknown) => prepareProtocolDeploymentContract(contract).identity,
  };
});
vi.mock("@/lib/control-plane/drafts", () => ({
  withDraftSubmission: (submission: { result?: unknown }, run: () => unknown) => {
    mocks.submission = submission;
    return run();
  },
  storeDraftRelease: mocks.store,
  draftStagingUrl: () => "/staging/draft",
}));
import { GET, POST } from "./route";
const full = prepareProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      dimensions: [],
      filters: [],
      relationships: [],
      measures: ["good", "held"].map((name) => ({
        name,
        aggregation: "sum",
        field: "amount",
        filters: [],
      })),
    },
  ],
}).contract;
const selected = prepareProtocolDeploymentContract({
  ...full,
  datasets: [{ ...full.datasets[0], measures: [full.datasets[0]!.measures[0]] }],
}).contract;
const selection = {
  contract: selected,
  ready: [{ dataset: "orders", measure: "good" }],
  held: [{ dataset: "orders", measure: "held", reasons: ["Unavailable proof"], issueIds: [] }],
  blockingReasons: [],
};
const body = {
  expectedDraftIdentity: prepareProtocolDeploymentContract(full).identity,
  expectedSelectionIdentity: prepareProtocolDeploymentContract(selected).identity,
  expectedWorkingRevision: 3,
  expectedRevision: null,
};
const request = (value = body) =>
  new Request("https://cloud.example/api/semantic-draft/passing", {
    method: "POST",
    body: JSON.stringify(value),
  });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({
    target: { project: { id: "env", currentRevision: null } },
    userId: "user",
    draftId: "draft",
    context: { organization: { id: "org" }, membership: { role: "owner" } },
  });
  mocks.load.mockResolvedValue({ contract: full, revision: 3, name: "review", archived: false });
  mocks.check.mockResolvedValue({
    selection,
    bundle: { releaseIdentity: "c".repeat(64) },
    gates: [],
    fullChecks: [{ outcome: "passed" }],
  });
  mocks.proof.mockResolvedValue(undefined);
  mocks.shared.mockResolvedValue(null);
  mocks.store.mockImplementation(async () => {
    mocks.submission!.result = { project: "project", draftId: "draft" };
  });
});
it("reviews and stages the exact selected subset without replacing the full working contract", async () => {
  const preview = await GET(new Request("https://cloud.example/api/semantic-draft/passing"));
  expect(await preview.json()).toMatchObject({
    workingRevision: 3,
    selectionIdentity: body.expectedSelectionIdentity,
    canPublish: true,
  });
  expect((await POST(request())).status).toBe(200);
  expect(mocks.store).toHaveBeenCalledWith(
    expect.objectContaining({ draftId: "draft", workingRevision: 3 }),
  );
  expect(mocks.proof).toHaveBeenCalled();
});
it("persists newer unavailable evidence before refusing staging, invalidating an older saved pass", async () => {
  const checks = [{ outcome: "skipped", proof: null }];
  mocks.check.mockResolvedValue({
    selection: { ...selection, contract: null },
    bundle: null,
    gates: [],
    fullChecks: checks,
  });
  expect((await POST(request())).status).toBe(422);
  expect(mocks.proof).toHaveBeenCalledWith(expect.anything(), checks);
  expect(mocks.store).not.toHaveBeenCalled();
});
it("refuses stale working revisions and substituted selections", async () => {
  expect((await POST(request({ ...body, expectedWorkingRevision: 2 }))).status).toBe(409);
  expect(mocks.check).not.toHaveBeenCalled();
  expect((await POST(request({ ...body, expectedSelectionIdentity: "d".repeat(64) }))).status).toBe(
    409,
  );
  expect(mocks.store).not.toHaveBeenCalled();
});
it("returns authorization failures before loading any draft", async () => {
  mocks.auth.mockResolvedValue({ response: new Response(null, { status: 403 }) });
  expect((await POST(request())).status).toBe(403);
  expect(mocks.load).not.toHaveBeenCalled();
});
it("lists the unscoped datasets of the subset, not of the whole draft", async () => {
  const dataset = (name: string, endpoint = true) => ({
    ...full.datasets[0]!,
    name,
    dimensions: [{ name: "tenant", source: { kind: "column", column: "tenant_id" } }],
    ...(endpoint ? { endpoint: { tenant: { kind: "not-required" } } } : {}),
  });
  mocks.load.mockResolvedValue({ contract: full, revision: 3, name: "review", archived: false });
  mocks.check.mockResolvedValue({
    // `users` is kept only as a dependency, so it has no endpoint and nothing can read it.
    selection: {
      ...selection,
      contract: { ...full, datasets: [dataset("orders"), dataset("users", false)] },
    },
    bundle: null,
    gates: [],
    fullChecks: [],
  });
  vi.spyOn(await import("@/lib/semantic-draft/publish/publish"), "draftIdentityOf").mockReturnValue(
    "a".repeat(64),
  );
  const preview = await GET(new Request("https://cloud.example/api/semantic-draft/passing"));
  expect((await preview.json()).unscopedDatasets).toEqual([
    { dataset: "orders", column: "tenant_id", via: null },
  ]);
});
