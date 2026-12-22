import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  loadOrCreateDraft: vi.fn(),
  loadDraft: vi.fn(),
  saveOnboardingAnswers: vi.fn(),
  applyIssueAnswers: vi.fn(),
  readRun: vi.fn(),
  prepareRun: vi.fn(),
  after: vi.fn(),
  getClickHouseConnection: vi.fn(),
}));

const fingerprint = JSON.stringify(["versioned:orders", "secret-sample"]);
vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: mocks.loadOrCreateDraft,
  loadDraft: mocks.loadDraft,
  saveOnboardingAnswers: mocks.saveOnboardingAnswers,
}));
vi.mock("@/lib/semantic-draft/issues/issues", async (original) => ({
  issueAnswerSchema: (await original<typeof import("@/lib/semantic-draft/issues/issues")>())
    .issueAnswerSchema,
  onboardingIssues: () => [
    { id: "versioned:orders", table: "orders", fingerprint, measures: ["orders.revenue"] },
  ],
  applyIssueAnswers: mocks.applyIssueAnswers,
  issueAnswersRequest: () => "Approved: count current rows of orders.",
}));
vi.mock("@/lib/semantic-draft/evidence/number-findings", () => ({ numberFindings: () => [] }));
vi.mock("@/lib/clickhouse/sample-policy-store", () => ({
  readSamplePolicy: async () => ({ mode: "none", overrides: [] }),
}));
vi.mock("@/lib/semantic-draft/checks/gates", () => ({ gateProtocol: () => ({ ok: true }) }));
vi.mock("@/lib/semantic-draft/runs/store", () => ({
  readRun: mocks.readRun,
  prepareRun: mocks.prepareRun,
  cancelRun: vi.fn(),
  RunConflictError: class extends Error {},
}));
vi.mock("@/lib/semantic-draft/runs/state", () => ({ runProgress: (run: unknown) => run }));
vi.mock("@/lib/semantic-draft/runs/worker", () => ({ runBackgroundBatch: vi.fn() }));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  getClickHouseConnection: mocks.getClickHouseConnection,
}));
vi.mock("@/lib/clickhouse/query-history-store", () => ({
  readHistoryConsent: async () => ({ revision: 1 }),
}));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({
    status: "found",
    target: { project: { id: "project-id" } },
  }),
}));

import type { OperationDefinition } from "./define";
import { OperationError } from "./errors";
import { draftsAnswer, draftsFindings, draftsRun, draftsRunStatus } from "./draft-onboarding";
import { runOperation } from "./run";
import { findingToken } from "./utils/agent-findings";

const draft = "00000000-0000-4000-8000-000000000009";
const run = (operation: unknown, raw: Record<string, unknown>) =>
  runOperation(
    operation as OperationDefinition,
    {
      userId: "user-id",
      organizationId: "org",
      organizationSlug: "acme",
      role: "admin",
      via: "oauth",
    },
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
const stored = {
  revision: 5,
  archived: false,
  projectId: "project-id",
  deploymentDraftId: draft,
  contract: { datasets: [] },
  onboardingResolutions: [],
  schema: {
    tables: [{ name: "orders", columns: [{ name: "email", type: "String" }] }],
    analysis: {
      findings: [
        {
          id: "versioned:orders",
          table: "orders",
          column: "email",
          samples: ["secret-sample"],
          proof: { rows: 3 },
        },
      ],
    },
  },
};

describe("onboarding findings over the connector", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadOrCreateDraft.mockResolvedValue(stored);
    mocks.loadDraft.mockResolvedValue(stored);
    mocks.applyIssueAnswers.mockReturnValue({ contract: {}, resolutions: [{}] });
  });

  it("lists findings without samples the policy withholds, proof or the raw fingerprint", async () => {
    const result = await run(draftsFindings, { project: "analytics", draft });
    expect(JSON.stringify(result)).not.toContain("secret-sample");
    expect(JSON.stringify(result)).not.toContain("proof");
    expect(result).toMatchObject({
      revision: 5,
      issues: [{ id: "versioned:orders", token: findingToken(fingerprint) }],
    });
  });

  // Both are GETs, so `readOnlyHint` on the connector, and a client
  // calls them without asking. They read the stored draft and create nothing.
  it("reads findings and run status without creating or claiming a draft", async () => {
    mocks.readRun.mockResolvedValue(null);
    await run(draftsFindings, { project: "analytics", draft });
    await expect(run(draftsRunStatus, { project: "analytics", draft })).resolves.toEqual({
      revision: 5,
      run: null,
    });
    expect(mocks.loadDraft).toHaveBeenCalledTimes(2);
    expect(mocks.loadOrCreateDraft).not.toHaveBeenCalled();

    const { SemanticDraftNotFoundError } = await import("@/lib/semantic-draft/draft/draft-errors");
    mocks.loadDraft.mockRejectedValue(
      new SemanticDraftNotFoundError("Open it with drafts_open first."),
    );
    expect(await code(run(draftsFindings, { project: "analytics", draft }))).toBe(
      "DRAFT_NOT_FOUND",
    );
    expect(await code(run(draftsRunStatus, { project: "analytics", draft }))).toBe(
      "DRAFT_NOT_FOUND",
    );
    expect(mocks.loadOrCreateDraft).not.toHaveBeenCalled();
  });

  it("records an answer against the current fingerprint, and refuses an old token", async () => {
    const answer = {
      issueId: "versioned:orders",
      token: findingToken(fingerprint),
      answer: "approve",
    };
    // Approving releases held measures: only after the user agrees.
    expect(
      await code(
        run(draftsAnswer, { project: "analytics", draft, expectedRevision: 5, answers: [answer] }),
      ),
    ).toBe("CONFIRMATION_REQUIRED");
    expect(mocks.applyIssueAnswers).not.toHaveBeenCalled();

    await expect(
      run(draftsAnswer, {
        project: "analytics",
        draft,
        expectedRevision: 5,
        answers: [answer],
        confirm: true,
      }),
    ).resolves.toEqual({ revision: 6, summary: "Approved: count current rows of orders." });
    expect(mocks.applyIssueAnswers).toHaveBeenCalledWith(
      expect.objectContaining({
        answers: [{ issueId: "versioned:orders", fingerprint, answer: "approve" }],
      }),
    );

    expect(
      await code(
        run(draftsAnswer, {
          project: "analytics",
          draft,
          expectedRevision: 5,
          answers: [{ ...answer, token: findingToken("old") }],
          confirm: true,
        }),
      ),
    ).toBe("FINDINGS_CHANGED");
  });

  it("starts checks in the background, and refuses without a connection", async () => {
    mocks.getClickHouseConnection.mockResolvedValue(null);
    const raw = { project: "analytics", draft, action: "start", expectedRevision: 5 };
    expect(await code(run(draftsRun, raw))).toBe("CONNECTION_NOT_SAVED");

    mocks.getClickHouseConnection.mockResolvedValue({ id: "connection" });
    mocks.prepareRun.mockResolvedValue({ id: "run-1", status: "queued", coverage: {} });
    await expect(run(draftsRun, raw)).resolves.toMatchObject({ run: { id: "run-1" } });
    expect(mocks.after).toHaveBeenCalledTimes(1);
  });
});
