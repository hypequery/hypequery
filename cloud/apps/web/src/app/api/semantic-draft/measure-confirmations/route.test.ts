import { beforeEach, expect, it, vi } from "vitest";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
import { measureCheckFingerprint } from "@hypequery/onboard-engine/measure-checks";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), load: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/semantic-draft/request", () => ({
  authorizeSemanticDraftRequest: mocks.auth,
  json: (body: unknown, status = 200) => Response.json(body, { status }),
  draftErrorResponse: () => Response.json({ error: "Conflict" }, { status: 409 }),
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.load,
  saveMeasureConfirmations: mocks.save,
}));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({ readDraftLedger: async () => [] }));
const admin = vi.hoisted(() => ({ is: vi.fn(async () => false) }));
vi.mock("@/lib/organizations/member-role", () => ({ isProjectOwnerOrAdmin: admin.is }));
import { POST } from "./route";

const contract = prepareProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "orders",
      description: "Orders.",
      source: "orders",
      tenant: { kind: "not-required" },
      dimensions: [],
      filters: [],
      relationships: [],
      measures: ["count", "capped", "passing"].map((name) => ({
        name,
        aggregation: "count",
        field: "amount",
        filters: [],
        label: name,
        description: `The ${name} measure.`,
      })),
    },
  ],
}).contract;
const tables = [
  {
    name: "orders",
    comment: "",
    supported: true,
    engine: "MergeTree",
    columns: [{ name: "amount", type: "UInt64", comment: "", supported: true }],
  },
];
const fingerprint = measureCheckFingerprint(contract, {
  database: "analytics",
  truncated: false,
  tables,
} as DiscoveredSchema);
const cell = (measure: string, check: string, extra: object) => ({
  dataset: "orders",
  measure,
  check,
  applicable: true,
  fingerprint,
  ...extra,
});
const schema = {
  database: "analytics",
  truncated: false,
  tables,
  measureChecks: [
    cell("count", "M1", {
      outcome: "passed",
      reason: "Agree",
      proof: { sql: "", result: {}, at: "" },
    }),
    cell("count", "M2", {
      outcome: "skipped",
      coverage: "no-verifier",
      reason: "No independent second route is implemented for this measure.",
      proof: null,
    }),
    ...["M1", "M2"].map((check) =>
      cell("passing", check, {
        outcome: "passed",
        reason: "Agree",
        proof: { sql: "", result: {}, at: "" },
      }),
    ),
    cell("capped", "M1", { outcome: "skipped", reason: "Budget exhausted.", proof: null }),
    cell("capped", "M2", {
      outcome: "skipped",
      coverage: "no-verifier",
      reason: "None.",
      proof: null,
    }),
  ],
};
const draft = {
  projectId: "env",
  deploymentDraftId: "draft",
  contract,
  schema,
  revision: 3,
  archived: false,
  onboardingResolutions: [],
};
const post = (body: object) =>
  POST(
    new Request("http://cloud.test/api/semantic-draft/measure-confirmations", {
      method: "POST",
      body: JSON.stringify({
        expectedWorkingRevision: 3,
        dataset: "orders",
        confirmed: true,
        asVerified: true,
        ...body,
      }),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({
    draftId: "draft",
    userId: "member",
    target: { project: { id: "env" } },
  });
  mocks.load.mockResolvedValue(draft);
  admin.is.mockResolvedValue(false);
});

it("records a confirmation for exactly the checks the app cannot run", async () => {
  const response = await post({ measure: "count" });
  expect(response.status).toBe(200);
  expect(mocks.save).toHaveBeenCalledWith(draft, [
    expect.objectContaining({
      dataset: "orders",
      measure: "count",
      checks: ["M2"],
      userId: "member",
    }),
  ]);
});

it("records a member's review of a passing measure without confirming any check", async () => {
  const response = await post({ measure: "passing" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ confirmed: true, checks: [] });
  expect(mocks.save).toHaveBeenCalledWith(draft, [
    expect.objectContaining({ measure: "passing", checks: [], userId: "member" }),
  ]);
});

it("refuses to confirm away a check that could not finish", async () => {
  const response = await post({ measure: "capped" });
  expect(response.status).toBe(409);
  expect((await response.json()).error).toContain("cannot clear");
  expect(mocks.save).not.toHaveBeenCalled();
});

it("requires the reviewed working revision", async () => {
  expect((await post({ measure: "count", expectedWorkingRevision: 2 })).status).toBe(409);
  expect(mocks.save).not.toHaveBeenCalled();
});

it("withdraws a confirmation", async () => {
  mocks.load.mockResolvedValue({
    ...draft,
    schema: {
      ...schema,
      measureConfirmations: [
        {
          dataset: "orders",
          measure: "count",
          checks: ["M2"],
          fingerprint: "f",
          userId: "a",
          at: "t",
        },
      ],
    },
  });
  expect((await post({ measure: "count", confirmed: false })).status).toBe(200);
  expect(mocks.save).toHaveBeenCalledWith(expect.anything(), []);
});

it("records an Admin's confirmation as correct as verified", async () => {
  admin.is.mockResolvedValue(true);
  expect((await post({ measure: "count" })).status).toBe(200);
  expect(mocks.save.mock.calls[0]![1][0]).toMatchObject({ measure: "count", byAdmin: true });
});

it("keeps an Admin's acceptance as unverified unverified", async () => {
  admin.is.mockResolvedValue(true);
  expect((await post({ measure: "count", asVerified: false })).status).toBe(200);
  expect(mocks.save.mock.calls[0]![1][0]).not.toHaveProperty("byAdmin");
});

it("requires saying whether a confirmation is as correct or as unverified", async () => {
  expect((await post({ measure: "count", asVerified: undefined })).status).toBe(400);
  expect(mocks.save).not.toHaveBeenCalled();
});
