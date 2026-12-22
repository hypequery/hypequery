import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Decision 0020 §6: a project whose model lives in a repository can't have
 * it changed from the app. The store refuses (it reads the owner before any
 * write); this checks that every model-editing operation reports that as
 * DRAFT_READ_ONLY, with the hand-off hint, rather than as a conflict or an
 * internal error.
 */

/** The store's refusal, as each mocked module would raise it. */
async function readOnlyError() {
  const { SemanticDraftReadOnlyError } = await import("@/lib/semantic-draft/draft/draft-errors");
  return new SemanticDraftReadOnlyError();
}

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadOrCreateDraft: async () => {
    throw await readOnlyError();
  },
  loadDraft: async () => {
    throw await readOnlyError();
  },
  saveSetupAnswers: vi.fn(),
  saveOnboardingAnswers: vi.fn(),
  readManagedBy: async () => "code",
}));
vi.mock("@/lib/semantic-draft/publish/publish", () => ({ draftIdentityOf: () => "a".repeat(64) }));
vi.mock("@/lib/assistant/draft-session", () => ({
  openDraftSession: async () => {
    throw await readOnlyError();
  },
}));
const saveFailure = vi.hoisted(() => ({ next: null as (() => Promise<unknown>) | null }));
vi.mock("@/lib/semantic-draft/save", () => ({
  saveWorkingDraft: async () => {
    throw await (saveFailure.next ?? readOnlyError)();
  },
}));
vi.mock("@/lib/control-plane/authoring", async () => {
  const { DeploymentIntakeError } = await import("@hypequery/deployment");
  return {
    ProjectOwnershipError: class extends DeploymentIntakeError {
      constructor(message: string) {
        super("HQ_INTAKE_CONFLICT", message);
      }
    },
  };
});
vi.mock("@/lib/deployments/draft-update", () => ({
  readDraftUpdate: async () => {
    throw await readOnlyError();
  },
  applyDraftUpdate: vi.fn(),
  DraftUpdateInputError: class extends Error {},
}));
vi.mock("@/lib/deployments/draft-resource", () => ({
  loadDraftResource: async () => ({
    target: { project: { id: "project-id" } },
    named: { source: "chat", archivedAt: new Date(), latestReleaseIdentity: "a".repeat(64) },
    draftId: "00000000-0000-4000-8000-000000000009",
  }),
}));
vi.mock("@/lib/deployments/draft-archive", () => ({ reopenArchivedDraft: vi.fn() }));
vi.mock("@/lib/semantic-draft/runs/store", () => ({ RunConflictError: class extends Error {} }));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({
    status: "found",
    target: { project: { id: "project-id" } },
  }),
}));

import type { OperationActor, OperationDefinition } from "./define";
import { draftsApplyUpdate, draftsReopen } from "./draft-lifecycle";
import { OPERATION_ERRORS, OperationError } from "./errors";
import { draftsAnswer, draftsRun, draftsSetup } from "./draft-onboarding";
import { draftsOpen, draftsSave } from "./drafts-publish";
import { runOperation } from "./run";

const draft = "00000000-0000-4000-8000-000000000009";
const identity = "a".repeat(64);
const answers = {
  description: "",
  audiences: [],
  tables: [],
  priorityMetrics: "",
  anchor: { metric: "", value: "", period: "", source: "" },
};

/** Every operation that changes a model. A new one belongs here. */
const MODEL_EDITING: [string, unknown, Record<string, unknown>][] = [
  ["drafts.open", draftsOpen, {}],
  ["drafts.setup", draftsSetup, { expectedRevision: 1, answers }],
  [
    "drafts.answer",
    draftsAnswer,
    {
      expectedRevision: 1,
      answers: [{ issueId: "x", token: "t".repeat(32), answer: "approve" }],
      confirm: true,
    },
  ],
  ["drafts.run", draftsRun, { action: "start", expectedRevision: 1 }],
  ["drafts.save", draftsSave, { expectedIdentity: identity }],
  [
    "drafts.applyUpdate",
    draftsApplyUpdate,
    {
      action: "apply",
      expectedRevision: 1,
      expectedBaseRevision: null,
      expectedPublishedRevision: null,
      expectedReleaseIdentity: null,
      resolutions: {},
    },
  ],
  [
    "drafts.reopen",
    draftsReopen,
    { expectedBaseRevision: identity, expectedReleaseIdentity: identity },
  ],
];

describe("code-owned projects (decision 0020 §6)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    saveFailure.next = null;
  });

  it.each(MODEL_EDITING)("%s is refused as DRAFT_READ_ONLY", async (_name, operation, raw) => {
    let caught: unknown;
    try {
      await runOperation(
        operation as OperationDefinition,
        {
          userId: "user-id",
          organizationId: "org",
          organizationSlug: "acme",
          role: "admin",
          via: "oauth",
        } as OperationActor,
        { project: "analytics", draft, ...raw },
        { requestId: "req_test", origin: "https://cloud.hypequery.com" },
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(OperationError);
    expect((caught as OperationError).code).toBe("DRAFT_READ_ONLY");
  });

  it("hands the change to the user's coding agent", () => {
    expect(OPERATION_ERRORS.DRAFT_READ_ONLY.hint).toContain("coding agent");
  });

  it("tells an ownership refusal on save apart from the draft moving", async () => {
    const [{ ProjectOwnershipError }, { DeploymentIntakeError }] = await Promise.all([
      import("@/lib/control-plane/authoring"),
      import("@hypequery/deployment"),
    ]);
    const save = async () => {
      try {
        await runOperation(
          draftsSave as OperationDefinition,
          {
            userId: "user-id",
            organizationId: "org",
            organizationSlug: "acme",
            role: "admin",
            via: "oauth",
          } as OperationActor,
          { project: "analytics", draft, expectedIdentity: identity },
          { requestId: "req_test", origin: "https://cloud.hypequery.com" },
        );
      } catch (error) {
        return (error as OperationError).code;
      }
    };

    saveFailure.next = async () => new ProjectOwnershipError("Lives in a repository.");
    expect(await save()).toBe("DRAFT_READ_ONLY");
    saveFailure.next = async () =>
      new DeploymentIntakeError("HQ_INTAKE_CONFLICT", "The draft changed or was deleted.");
    expect(await save()).toBe("STALE_REVISION");
  });
});
