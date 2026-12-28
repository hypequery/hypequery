import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  release: vi.fn(),
  published: vi.fn(),
  working: vi.fn(),
  usage: vi.fn(),
  retentionDays: vi.fn(async () => 7),
}));
vi.mock("@/lib/control-plane/postgres", () => ({
  readVerifiedStoredDeploymentRelease: mocks.release,
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readPublishedDeploymentContract: mocks.published,
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ readDraft: mocks.working }));
vi.mock("@/lib/retention/store", () => ({ readProjectRetentionDays: mocks.retentionDays }));
vi.mock("../../request-logs/store", () => ({ readBreakingUsageRows: mocks.usage }));
import { readDraftConsumerImpact } from "./draft-impact";
const contract = {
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
};
const draft = {
  id: "draft",
  name: "Sales fix",
  source: "chat" as const,
  latestReleaseIdentity: "release",
};
const target = { project: "analytics", environment: "production" };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.published.mockResolvedValue({
    deployment: contract,
    activationRevision: "published-identity",
  });
  const after = structuredClone(contract);
  after.datasets[0]!.measures[0]!.field = "newAmount";
  mocks.release.mockResolvedValue({ projectId: "env", bundle: { contract: after } });
  mocks.usage.mockResolvedValue({
    rows: [
      {
        actorKind: "credential",
        actorId: "key",
        actorLabel: "Production key",
        transport: "rest",
        datasetName: "orders",
        requestBody: { kind: "dataset", dataset: "orders", measures: ["revenue"] },
        requests: 4,
        lastSeenAt: new Date("2026-10-17T11:00:00Z"),
      },
    ],
    truncated: true,
  });
});
describe("consumer-impact snapshot", () => {
  it("compares the saved staging model against Published with a bounded seven-day window", async () => {
    const now = new Date("2026-10-18T12:00:00Z");
    const result = await readDraftConsumerImpact("env", target, draft, now);
    expect(result).toMatchObject({
      model: "saved",
      releaseIdentity: "release",
      publishedRevision: "published-identity",
      since: "2026-10-11T12:00:00.000Z",
      until: now.toISOString(),
      requests: 4,
      truncated: true,
    });
    expect(mocks.usage).toHaveBeenCalledWith("env", {
      since: new Date("2026-10-11T12:00:00Z"),
      until: now,
      datasets: ["orders"],
    });
    expect(mocks.working).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('"requestBody"');
    expect(JSON.stringify(result)).not.toContain('"newAmount"');
  });
  it("refuses a saved release owned by another project", async () => {
    mocks.release.mockResolvedValue({ projectId: "foreign", bundle: { contract } });
    expect(await readDraftConsumerImpact("env", target, draft)).toBeUndefined();
    expect(mocks.usage).not.toHaveBeenCalled();
  });
  it("labels a never-saved chat working copy and does not scan code drafts without a release", async () => {
    mocks.working.mockResolvedValue({ contract });
    expect(
      await readDraftConsumerImpact("env", target, { ...draft, latestReleaseIdentity: null }),
    ).toMatchObject({ model: "working", releaseIdentity: null });
    expect(mocks.working).toHaveBeenCalledWith("env", "draft");
    expect(
      await readDraftConsumerImpact("env", target, {
        ...draft,
        source: "code",
        latestReleaseIdentity: null,
      }),
    ).toBeUndefined();
  });
  it("does not present missing Published as a zero-impact report", async () => {
    mocks.published.mockResolvedValue(undefined);
    expect(await readDraftConsumerImpact("env", target, draft)).toBeUndefined();
    expect(mocks.usage).not.toHaveBeenCalled();
  });
});
