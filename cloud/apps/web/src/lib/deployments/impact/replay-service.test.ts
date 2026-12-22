import { beforeEach, expect, it, vi } from "vitest";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
const mocks = vi.hoisted(() => ({ memberGateway: vi.fn(), history: vi.fn() }));
vi.mock("@/lib/gateway/execute-handler", () => ({
  handleMemberExecuteRequest: mocks.memberGateway,
}));
vi.mock("../../request-logs/store", () => ({ readBreakingUsageRows: mocks.history }));
import { replayDraftUsage } from "./replay-service";
const contract = prepareProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      source: "orders",
      tenant: { kind: "not-required" },
      endpoint: {
        access: { kind: "authenticated", roles: [], scopes: [] },
        tenant: { kind: "not-required" },
        path: "/api/orders",
      },
      dimensions: [],
      measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
      filters: [],
      relationships: [],
    },
  ],
}).contract;
const published = {
  deployment: contract,
  activationRevision: "published",
  releaseIdentity: "release-published",
};
const draft = {
  ...published,
  deployment: structuredClone(contract),
  activationRevision: "draft",
  releaseIdentity: "release-draft",
};
const request = () =>
  new Request("https://cloud.example/api/drafts/draft/impact/replay", {
    method: "POST",
    headers: {
      cookie: "session=reviewer",
      authorization: "Bearer original-caller",
      origin: "https://cloud.example",
      "x-hypequery-tenant-id": "original-tenant",
    },
  });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.memberGateway.mockResolvedValue(Response.json({ data: [{ revenue: 4 }] }));
  mocks.history.mockResolvedValue({
    rows: [
      { requestBody: { kind: "dataset", dataset: "orders", measures: ["revenue"], limit: 5000 } },
    ],
    truncated: false,
  });
});
it("runs as the reviewer through the member path, without forwarding cookie, bearer or tenant", async () => {
  // Fresh responses are needed because each gateway result is consumed once.
  mocks.memberGateway.mockImplementation(async () => Response.json({ data: [{ revenue: 4 }] }));
  const result = await replayDraftUsage({
    request: request(),
    projectId: "env",
    target: { project: "analytics", environment: "production" },
    draftId: "draft",
    published,
    draft,
    member: { userId: "reviewer" },
  });
  expect(result.results[0]?.outcome).toBe("same");
  expect(mocks.memberGateway).toHaveBeenCalledTimes(2);
  for (const [replay, path, context, member] of mocks.memberGateway.mock.calls) {
    expect(replay.headers.get("cookie")).toBeNull();
    expect(replay.headers.get("authorization")).toBeNull();
    expect(replay.headers.get("x-hypequery-tenant-id")).toBeNull();
    expect(member).toEqual({ userId: "reviewer" });
    expect(path).toEqual(["api", "orders"]);
    expect(await replay.json()).toMatchObject({ limit: 50 });
    expect(context.target).toEqual({ project: "analytics", environment: "production" });
  }
  const calls = mocks.memberGateway.mock.calls;
  expect(calls[0]![2].draftId).toBeUndefined();
  expect(calls[1]![2].draftId).toBe("draft");
  expect(await calls[0]![2].readSnapshot()).toBe(published);
  expect(await calls[1]![2].readSnapshot()).toBe(draft);
});
it("does not invoke an unavailable dataset on the draft", async () => {
  const result = await replayDraftUsage({
    request: request(),
    projectId: "env",
    target: { project: "analytics", environment: "production" },
    draftId: "draft",
    published,
    draft: { ...draft, deployment: { ...contract, datasets: [] } },
    member: { userId: "reviewer" },
  });
  expect(mocks.memberGateway).toHaveBeenCalledOnce();
  expect(result.results[0]).toMatchObject({
    outcome: "not-compared",
    draft: { status: 404, rows: null },
  });
});
