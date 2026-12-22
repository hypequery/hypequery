import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadDraftResource: vi.fn(),
  readDraft: vi.fn(),
  readDraftLedger: vi.fn(),
  readSamplePolicy: vi.fn(),
  replayNamedDraft: vi.fn(),
}));

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/deployments/draft-resource", () => ({
  loadDraftResource: mocks.loadDraftResource,
}));
vi.mock("@/lib/semantic-draft/draft/draft-record", () => ({ readDraft: mocks.readDraft }));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({
  readDraftLedger: mocks.readDraftLedger,
}));
vi.mock("@/lib/clickhouse/sample-policy-store", () => ({
  readSamplePolicy: mocks.readSamplePolicy,
}));
vi.mock("@/lib/deployments/impact/named-draft-replay", () => ({
  replayNamedDraft: mocks.replayNamedDraft,
}));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({
    status: "found",
    target: { project: { id: "project-id" } },
  }),
}));

import type { OperationActor, OperationDefinition } from "./define";
import { draftsEvidence, draftsReplay } from "./draft-evidence";
import { OperationError } from "./errors";
import { runOperation } from "./run";

const draft = "00000000-0000-4000-8000-000000000009";
const run = (operation: unknown, raw: Record<string, unknown>, role = "member") =>
  runOperation(
    operation as OperationDefinition,
    {
      userId: "user-id",
      organizationId: "org",
      organizationSlug: "acme",
      role,
      via: "oauth",
    } as OperationActor,
    raw,
    { requestId: "req_test", origin: "https://cloud.hypequery.com" },
  );
async function code(promise: Promise<unknown>) {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof OperationError) return error.code;
    throw error;
  }
}
const resource = (projectId = "project-id") => ({
  target: { project: { id: projectId, currentRevision: "published" }, target: {} },
  named: { latestReleaseIdentity: "release", source: "chat", archivedAt: null },
  draftId: draft,
});
const SECRET = "ann@example.com";
const stored = {
  revision: 7,
  schema: {
    tables: [
      {
        name: "users",
        columns: [{ name: "email", type: "String", stats: { distinct: 1, samples: [SECRET] } }],
      },
    ],
  },
};
const entry = {
  id: "entry-1",
  logicalKey: "decision:statuses:users",
  kind: "decision",
  claim: `Exclude ${SECRET}.`,
  evidence: "Explicit onboarding answer recorded by a project member.",
  proof: { sql: "SELECT secret_sql", result: [SECRET], at: "2026-11-01T00:00:00.000Z" },
  confidence: "medium",
  impact: "Business definition chosen.",
  appliesTo: { tables: ["users"], measures: [] },
  status: "active",
  fingerprint: "raw-fingerprint",
  recordedAt: "2026-11-01T00:00:00.000Z",
};

describe("drafts.evidence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadDraftResource.mockResolvedValue(resource());
    mocks.readDraft.mockResolvedValue(stored);
    mocks.readDraftLedger.mockResolvedValue([
      entry,
      { ...entry, id: "entry-2", logicalKey: "future-kind:x", claim: "unvetted" },
    ]);
    mocks.readSamplePolicy.mockResolvedValue({ mode: "detected", overrides: [] });
  });

  it("returns the ledger without proof, fingerprints or samples the policy withholds", async () => {
    const result = await run(draftsEvidence, { project: "analytics", draft });
    const text = JSON.stringify(result);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("secret_sql");
    expect(text).not.toContain("raw-fingerprint");
    expect(text).not.toContain("unvetted");
    expect(result).toMatchObject({
      revision: 7,
      samplePolicy: "detected",
      omitted: 1,
      entries: [
        {
          id: "entry-1",
          family: "decision",
          claim: "Exclude [withheld].",
          hasProof: true,
          withheld: ["proof", "sample-values"],
        },
      ],
    });
    expect(mocks.readDraftLedger).toHaveBeenCalledWith("project-id", draft);
  });

  it("sends a sample only when the policy does", async () => {
    mocks.readSamplePolicy.mockResolvedValue({
      mode: "none",
      overrides: [{ table: "users", column: "email", send: true }],
    });
    expect(
      ((await run(draftsEvidence, { project: "analytics", draft })) as { entries: unknown[] })
        .entries,
    ).toMatchObject([{ claim: `Exclude [withheld].` }]);
    mocks.readSamplePolicy.mockResolvedValue({
      mode: "all",
      overrides: [],
    });
    expect(
      ((await run(draftsEvidence, { project: "analytics", draft })) as { entries: unknown[] })
        .entries,
    ).toMatchObject([{ claim: `Exclude ${SECRET}.`, withheld: ["proof"] }]);
  });

  it("refuses another project's or organisation's draft before reading anything", async () => {
    mocks.loadDraftResource.mockResolvedValue(resource("other-project"));
    expect(await code(run(draftsEvidence, { project: "analytics", draft }))).toBe(
      "DRAFT_NOT_FOUND",
    );
    mocks.loadDraftResource.mockResolvedValue(null);
    expect(await code(run(draftsEvidence, { project: "analytics", draft }))).toBe(
      "DRAFT_NOT_FOUND",
    );
    expect(mocks.loadDraftResource).toHaveBeenCalledWith("org", draft);
    expect(mocks.readDraftLedger).not.toHaveBeenCalled();
  });

  it("reads a code draft, which has no working model, as an empty ledger", async () => {
    mocks.readDraft.mockResolvedValue(null);
    expect(await run(draftsEvidence, { project: "analytics", draft })).toEqual({
      revision: null,
      samplePolicy: "detected",
      entries: [],
      omitted: 0,
    });
  });

  it("reads the ledger before the schema it is cut by, so the schema is never the older", async () => {
    const order: string[] = [];
    mocks.readDraftLedger.mockImplementation(async () => {
      order.push("ledger");
      return [entry];
    });
    mocks.readDraft.mockImplementation(async () => {
      order.push("draft");
      return stored;
    });
    await run(draftsEvidence, { project: "analytics", draft });
    expect(order).toEqual(["ledger", "draft"]);
  });

  it("leaves out a superseded entry and counts it", async () => {
    mocks.readDraftLedger.mockResolvedValue([
      entry,
      { ...entry, id: "entry-old", status: "superseded", claim: "Exclude old-value-771." },
    ]);
    const result = await run(draftsEvidence, { project: "analytics", draft });
    expect(JSON.stringify(result)).not.toContain("old-value-771");
    expect(result).toMatchObject({ omitted: 1, entries: [{ id: "entry-1" }] });
  });

  it("needs a role that can publish", async () => {
    expect(await code(run(draftsEvidence, { project: "analytics", draft }, "viewer"))).toBe(
      "FORBIDDEN",
    );
  });
});

describe("drafts.replay", () => {
  const input = {
    project: "analytics",
    draft,
    releaseIdentity: "release",
    publishedRevision: "published",
  };
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadDraftResource.mockResolvedValue(resource());
    mocks.replayNamedDraft.mockResolvedValue({
      status: "replayed",
      replay: {
        results: [
          {
            dataset: "orders",
            published: { status: 200, rows: 3 },
            draft: { status: 200, rows: 2 },
            outcome: "different",
            // Never declared, so never returned.
            rows: [{ email: SECRET }],
          },
        ],
        selected: 1,
        stopped: false,
        data: [SECRET],
      },
    });
  });

  it("replays as the acting member and returns only statuses, counts and outcomes", async () => {
    const result = await run(draftsReplay, input);
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(result).toEqual({
      replay: {
        results: [
          {
            dataset: "orders",
            published: { status: 200, rows: 3 },
            draft: { status: 200, rows: 2 },
            outcome: "different",
          },
        ],
        selected: 1,
        stopped: false,
      },
    });
    expect(mocks.replayNamedDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        draftId: draft,
        releaseIdentity: "release",
        publishedRevision: "published",
        member: { userId: "user-id" },
        resource: expect.objectContaining({ draftId: draft }),
      }),
    );
  });

  it("refuses a draft with no saved release, or a release or Production that moved", async () => {
    mocks.replayNamedDraft.mockResolvedValue({ status: "not-saved" });
    expect(await code(run(draftsReplay, input))).toBe("DRAFT_NOT_READY");
    mocks.replayNamedDraft.mockResolvedValue({ status: "moved" });
    expect(await code(run(draftsReplay, input))).toBe("RELEASE_MOVED");
  });

  it("refuses another project's draft before replaying anything", async () => {
    mocks.loadDraftResource.mockResolvedValue(resource("other-project"));
    expect(await code(run(draftsReplay, input))).toBe("DRAFT_NOT_FOUND");
    expect(mocks.replayNamedDraft).not.toHaveBeenCalled();
  });

  it("offers evidence as a read and replay, which runs metered queries, as a write", () => {
    expect(draftsEvidence.http.method).toBe("GET");
    expect(draftsReplay.http.method).toBe("POST");
    expect(draftsReplay.destructive).toBe(false);
    expect(draftsReplay.surfaces?.connector).not.toBe(false);
    expect(draftsEvidence.surfaces?.connector).not.toBe(false);
  });
});
