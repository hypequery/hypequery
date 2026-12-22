import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  DraftUpdateInputError: class extends Error {
    constructor(
      message: string,
      readonly kind: "conflict" | "not-ready" = "not-ready",
    ) {
      super(message);
    }
  },
  loadDraftResource: vi.fn(),
  deleteDraft: vi.fn(),
  renameDraft: vi.fn(),
  readDraftConsumerImpact: vi.fn(),
  readDraftUpdate: vi.fn(),
  applyDraftUpdate: vi.fn(),
  loadDraft: vi.fn(),
  loadOrCreateDraft: vi.fn(),
}));

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/deployments/draft-resource", () => ({
  loadDraftResource: mocks.loadDraftResource,
  workingDraftView: (working: { deploymentDraftId: string }) => ({ id: working.deploymentDraftId }),
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  loadDraft: mocks.loadDraft,
  loadOrCreateDraft: mocks.loadOrCreateDraft,
}));
vi.mock("@/lib/deployments/draft-admin-service", () => ({
  deleteDraft: mocks.deleteDraft,
  renameDraft: mocks.renameDraft,
}));
vi.mock("@/lib/deployments/impact/draft-impact", () => ({
  readDraftConsumerImpact: mocks.readDraftConsumerImpact,
}));
vi.mock("@/lib/deployments/draft-update", () => ({
  readDraftUpdate: mocks.readDraftUpdate,
  applyDraftUpdate: mocks.applyDraftUpdate,
  DraftUpdateInputError: mocks.DraftUpdateInputError,
}));
vi.mock("@/lib/semantic-draft/draft/draft-errors", () => ({
  SemanticDraftReadOnlyError: class extends Error {},
  SemanticDraftNotFoundError: class extends Error {},
  SemanticDraftConflictError: class extends Error {},
}));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({
    status: "found",
    target: { project: { id: "project-id" } },
  }),
}));

import type { OperationActor, OperationDefinition } from "./define";
import {
  draftsApplyUpdate,
  draftsDelete,
  draftsGet,
  draftsImpact,
  draftsRefreshBase,
  draftsRename,
} from "./draft-lifecycle";
import { OperationError } from "./errors";
import { runOperation } from "./run";

const draft = "00000000-0000-4000-8000-000000000009";
const release = "a".repeat(64);
const published = "b".repeat(64);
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
  target: {
    project: { id: projectId, currentRevision: published },
    target: {},
  },
  named: { latestReleaseIdentity: release, source: "cloud", archivedAt: null },
  draftId: draft,
});

describe("draft lifecycle operations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadDraftResource.mockResolvedValue(resource());
  });

  it("acts only on a draft of the project", async () => {
    mocks.loadDraftResource.mockResolvedValue(resource("other-project"));
    expect(await code(run(draftsRename, { project: "analytics", draft, name: "Q4" }))).toBe(
      "DRAFT_NOT_FOUND",
    );
    expect(mocks.renameDraft).not.toHaveBeenCalled();
  });

  // A GET, so `readOnlyHint` on the connector; a client calls it unasked.
  it("reads a draft without creating a working copy or claiming the project", async () => {
    mocks.loadDraft.mockResolvedValue({ deploymentDraftId: draft });
    await expect(run(draftsGet, { project: "analytics", draft })).resolves.toEqual({
      draft: { id: draft },
    });
    expect(mocks.loadDraft).toHaveBeenCalledWith(expect.anything(), "user-id", draft);
    expect(mocks.loadOrCreateDraft).not.toHaveBeenCalled();
  });

  it("deletes only with confirm, and any creator's draft only for organisation managers", async () => {
    expect(await code(run(draftsDelete, { project: "analytics", draft }))).toBe(
      "CONFIRMATION_REQUIRED",
    );
    mocks.deleteDraft.mockResolvedValue(true);
    await run(draftsDelete, { project: "analytics", draft, confirm: true });
    expect(mocks.deleteDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({ anyCreator: false, userId: "user-id" }),
    );
    await run(draftsDelete, { project: "analytics", draft, confirm: true }, "owner");
    expect(mocks.deleteDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({ anyCreator: true }),
    );
  });

  it("reads impact only for the release that was reviewed", async () => {
    expect(
      await code(
        run(draftsImpact, { project: "analytics", draft, releaseIdentity: "c".repeat(64) }),
      ),
    ).toBe("RELEASE_MOVED");
    mocks.readDraftConsumerImpact.mockResolvedValue({
      releaseIdentity: release,
      publishedRevision: published,
      consumers: [],
    });
    await expect(
      run(draftsImpact, { project: "analytics", draft, releaseIdentity: release }),
    ).resolves.toMatchObject({ impact: { consumers: [] } });
  });

  it("applies an update only at the identities read and with every conflict chosen", async () => {
    const update = {
      workingRevision: 3,
      baseRevision: null,
      publishedRevision: published,
      latestReleaseIdentity: null,
      canApply: false,
    };
    mocks.readDraftUpdate.mockResolvedValue({ update });
    const raw = {
      project: "analytics",
      draft,
      action: "apply",
      expectedRevision: 3,
      expectedBaseRevision: null,
      expectedPublishedRevision: published,
      expectedReleaseIdentity: null,
      resolutions: {},
    };
    expect(await code(run(draftsApplyUpdate, { ...raw, expectedRevision: 2 }))).toBe(
      "STALE_REVISION",
    );
    expect(await code(run(draftsApplyUpdate, raw))).toBe("UPDATE_CONFLICTS");

    // A draft that isn't ready (here: already current) isn't a conflict to resolve.
    mocks.readDraftUpdate.mockRejectedValueOnce(
      new mocks.DraftUpdateInputError(
        "This draft is already based on the current Production version.",
      ),
    );
    expect(await code(run(draftsApplyUpdate, raw))).toBe("DRAFT_NOT_READY");
    mocks.readDraftUpdate.mockRejectedValueOnce(
      new mocks.DraftUpdateInputError(
        "A conflict choice no longer matches this update.",
        "conflict",
      ),
    );
    expect(await code(run(draftsApplyUpdate, raw))).toBe("UPDATE_CONFLICTS");

    mocks.readDraftUpdate.mockResolvedValue({ update: { ...update, canApply: true } });
    mocks.applyDraftUpdate.mockResolvedValue({ revision: 4 });
    await expect(run(draftsApplyUpdate, raw)).resolves.toMatchObject({
      draft: { id: draft, baseRevision: published, revision: 4 },
    });
  });
});

describe("drafts.refreshBase", () => {
  it("needs confirmation: publishing then drops Production's newer changes", () => {
    expect(draftsRefreshBase.destructive).toBe(true);
  });
});
