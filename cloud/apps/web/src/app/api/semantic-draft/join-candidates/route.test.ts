import { beforeEach, describe, expect, it, vi } from "vitest";
import { validateProtocolDeploymentContract } from "@hypequery/protocol";
const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  credentials: vi.fn(),
  candidates: vi.fn(),
  measures: vi.fn(),
  historyHints: vi.fn(),
}));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.auth,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
  draftErrorResponse: () => Response.json({}, { status: 409 }),
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.load,
  saveJoinCandidates: mocks.save,
  SemanticDraftConnectionError: class extends Error {},
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  getStoredClickHouseConnection: mocks.credentials,
}));
vi.mock("@/lib/semantic-draft/evidence/history-join-hints", () => ({
  authorizedHistoryJoinHints: mocks.historyHints,
}));
vi.mock("@hypequery/onboard-engine/join-candidate-runner", () => ({
  verifyJoinCandidates: mocks.candidates,
}));
vi.mock("@hypequery/onboard-engine/measure-checks", async (original) => ({
  ...(await original<typeof import("@hypequery/onboard-engine/measure-checks")>()),
  verifyMeasures: mocks.measures,
}));
import { POST } from "./route";
import {
  joinCandidateFingerprint,
  type JoinCandidateReport,
} from "@hypequery/onboard-engine/join-candidates";
import { measureCheckFingerprint } from "@hypequery/onboard-engine/measure-checks";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
const schema: DiscoveredSchema = {
  database: "db",
  truncated: false,
  tables: ["orders", "customers"].map((name) => ({
    name,
    supported: true,
    comment: "",
    engine: "MergeTree",
    columns: ["id", "customer_id"].map((name) => ({
      name,
      type: "UInt64",
      supported: true,
      comment: "",
    })),
  })),
};
const contract = validateProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: ["orders", "customers"].map((name) => ({
    name,
    source: name,
    dimensions: [],
    tenant: { kind: "not-required" },
    measures: [{ name: "total", aggregation: "count", field: "id", filters: [] }],
    relationships: [],
    filters: [],
  })),
});
const report = (): JoinCandidateReport => ({
  fingerprint: joinCandidateFingerprint(schema),
  at: "2026-10-24T00:00:00Z",
  queries: 1,
  omitted: 0,
  candidates: [
    {
      id: "a".repeat(64),
      child: { table: "orders", column: "customer_id" },
      parent: { table: "customers", column: "id" },
      entityNameMatch: true,
      sources: ["name"],
      fingerprint: joinCandidateFingerprint(schema),
      outcome: "proposed",
      reason: "Measured candidate only",
      proof: {
        sql: "SELECT current_count",
        result: { matched_keys: 40 },
        at: "2026-10-24T00:00:00Z",
      },
    },
  ],
});
const draft = () => ({
  projectId: "env",
  deploymentDraftId: "draft",
  revision: 4,
  archived: false,
  contract,
  setupAnswers: { tables: ["orders", "customers"] },
  schema: { ...schema, joinCandidates: report() },
});
function request(action = "check", revision = 4) {
  return new Request("https://cloud.example/api/semantic-draft/join-candidates", {
    method: "POST",
    body: JSON.stringify({
      action,
      revision,
      ...(action !== "check" ? { candidateId: "a".repeat(64) } : {}),
    }),
  });
}
describe("join candidate API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue({
      draftId: "draft",
      userId: "member",
      context: { organization: { id: "org" } },
      target: { target: { project: "project", environment: "production" } },
    });
    mocks.historyHints.mockResolvedValue([]);
    mocks.load.mockResolvedValue(draft());
    mocks.save.mockResolvedValue(undefined);
    mocks.credentials.mockResolvedValue({ password: "server-secret" });
    mocks.candidates.mockImplementation(async () => report());
    mocks.measures.mockImplementation(async (_credentials, _query, currentSchema, next) => [
      {
        check: "J1",
        dataset: "orders",
        measure: "total",
        relationship: "customers",
        applicable: true,
        outcome: "passed",
        fingerprint: measureCheckFingerprint(next, currentSchema),
        reason: "Full fan-out proof",
        proof: {
          sql: "SELECT full_fanout",
          result: { primary_rows: 80, secondary_rows: 80 },
          at: "2026-10-24T00:00:00Z",
        },
      },
    ]);
  });
  it("persists observations without adding a relationship or invoking measure verification", async () => {
    expect((await POST(request())).status).toBe(200);
    expect(mocks.measures).not.toHaveBeenCalled();
    expect(mocks.save.mock.calls[0]?.[3]).toBeUndefined();
    expect(contract.datasets[0]?.relationships).toEqual([]);
  });
  it("uses authorized history only as candidate hints without accepting a relationship", async () => {
    const hint = {
      child: { table: "orders", column: "customer_id" },
      parent: { table: "customers", column: "id" },
      source: "query-history",
    };
    mocks.historyHints.mockResolvedValue([hint]);
    expect((await POST(request())).status).toBe(200);
    expect(mocks.historyHints).toHaveBeenCalledWith(
      "org",
      expect.objectContaining({ revision: 4 }),
    );
    expect(mocks.candidates.mock.calls[0]?.[4]).toContainEqual(hint);
    expect(mocks.measures).not.toHaveBeenCalled();
    expect(mocks.save.mock.calls[0]?.[3]).toBeUndefined();
  });
  it("requires explicit acceptance, fresh candidate proof and current full J1 before applying one relationship", async () => {
    expect((await POST(request("accept"))).status).toBe(200);
    expect(mocks.candidates).toHaveBeenCalledTimes(1);
    expect(mocks.measures).toHaveBeenCalledTimes(1);
    const saved = mocks.save.mock.calls[0];
    expect(saved?.[3].datasets[0].relationships).toHaveLength(1);
    expect(saved?.[1].joinCandidates.candidates[0].decision).toMatchObject({
      kind: "accepted",
      userId: "member",
      dataset: "orders",
      relationship: "customers",
    });
    expect(saved?.[1].measureChecks[0].check).toBe("J1");
  });
  it("keeps the model unchanged but persists customer-only failed temporary J1 proof", async () => {
    mocks.measures.mockResolvedValue([
      {
        check: "J1",
        dataset: "orders",
        relationship: "customers",
        measure: "total",
        applicable: true,
        outcome: "failed",
        reason: "Fan-out",
        fingerprint: "temporary",
        proof: { result: { secondary_rows: 160 } },
      },
    ]);
    expect((await POST(request("accept"))).status).toBe(422);
    expect(mocks.save.mock.calls[0]?.[3]).toBeUndefined();
    expect(mocks.save.mock.calls[0]?.[1].joinCandidates.candidates[0].fanOutProof[0].outcome).toBe(
      "failed",
    );
    expect(contract.datasets[0]?.relationships).toEqual([]);
  });
  it("persists an explicit rejection without any source query or contract edit", async () => {
    expect((await POST(request("reject"))).status).toBe(200);
    expect(mocks.credentials).not.toHaveBeenCalled();
    expect(mocks.save.mock.calls[0]?.[1].joinCandidates.candidates[0].decision.kind).toBe(
      "rejected",
    );
  });
  it("does not query for stale revisions or failed authorisation and reports CAS conflicts", async () => {
    expect((await POST(request("check", 3))).status).toBe(409);
    expect(mocks.candidates).not.toHaveBeenCalled();
    mocks.auth.mockResolvedValueOnce({ response: Response.json({}, { status: 403 }) });
    expect((await POST(request())).status).toBe(403);
    mocks.save.mockRejectedValue(new Error("concurrent edit"));
    expect((await POST(request())).status).toBe(409);
  });
});
