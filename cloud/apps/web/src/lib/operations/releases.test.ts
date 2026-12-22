import { DeploymentActivationError } from "@hypequery/deployment";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentPublishedVersion: vi.fn(),
  findProjectVersion: vi.fn(),
  rollbackProjectVersion: vi.fn(),
  listProjectDrafts: vi.fn(),
  promoteDraft: vi.fn(),
}));

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/deployments/versions", () => ({
  getCurrentPublishedVersion: mocks.getCurrentPublishedVersion,
}));
vi.mock("@/lib/deployments/version-service", () => ({
  findProjectVersion: mocks.findProjectVersion,
  rollbackProjectVersion: mocks.rollbackProjectVersion,
  listProjectVersions: vi.fn(),
  readProjectVersion: vi.fn(),
}));
vi.mock("@/lib/deployments/drafts", () => ({ listProjectDrafts: mocks.listProjectDrafts }));
vi.mock("@/lib/deployments/promote-service", () => ({ promoteDraft: mocks.promoteDraft }));
vi.mock("@/lib/control-plane/postgres", () => ({ readVerifiedStoredDeploymentRelease: vi.fn() }));
vi.mock("@/lib/deployments/code-draft-check-store", () => ({ ensureCodeDraftChecks: vi.fn() }));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({ status: "found", target }),
}));

import type { OperationDefinition } from "./define";
import { OperationError } from "./errors";
import { draftsPromote } from "./drafts-publish";
import { releasesRollback, releasesStatus } from "./releases";
import { runOperation } from "./run";

const target = {
  project: {
    id: "project-id",
    name: "Analytics",
    slug: "analytics",
    protocolName: "acme:analytics",
    endpointSlug: "acme-analytics",
    currentRevision: "a".repeat(64),
  },
  target: { project: "acme:analytics", environment: "production" },
};
const actor = {
  userId: "user-id",
  organizationId: "organization-id",
  organizationSlug: "acme",
  role: "member",
  via: "bearer" as const,
};
const run = (operation: unknown, raw: Record<string, unknown>) =>
  runOperation(operation as OperationDefinition, actor, raw, {
    requestId: "req_test",
    origin: "https://cloud.hypequery.com",
  });
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof OperationError ? error.code : error),
  );

describe("release operations", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reports what is live, with the revision a rollback or publish needs", async () => {
    mocks.getCurrentPublishedVersion.mockResolvedValue({
      currentVersion: "v3",
      currentRevision: "a".repeat(64),
    });

    await expect(run(releasesStatus, { project: "analytics" })).resolves.toEqual({
      live: true,
      currentVersion: "v3",
      currentRevision: "a".repeat(64),
    });
    expect(mocks.getCurrentPublishedVersion).toHaveBeenCalledWith("project-id");
  });

  it("rolls back only with confirmation, and names a missing version or a moved release", async () => {
    const input = { project: "analytics", version: "v2", expectedRevision: "a".repeat(64) };

    expect(await failure(run(releasesRollback, input))).toBe("CONFIRMATION_REQUIRED");

    mocks.findProjectVersion.mockResolvedValueOnce(undefined);
    expect(await failure(run(releasesRollback, { ...input, confirm: true }))).toBe(
      "VERSION_NOT_FOUND",
    );

    mocks.findProjectVersion.mockResolvedValue({ label: "v2", number: 2 });
    mocks.rollbackProjectVersion.mockResolvedValueOnce({ status: "conflict", current: null });
    expect(await failure(run(releasesRollback, { ...input, confirm: true }))).toBe("RELEASE_MOVED");

    mocks.rollbackProjectVersion.mockResolvedValueOnce({ status: "activated", activation: {} });
    await expect(run(releasesRollback, { ...input, confirm: true })).resolves.toEqual({
      status: "activated",
      version: "v2",
    });
  });

  it("turns Core's refusal into a correctable error with its message", async () => {
    mocks.findProjectVersion.mockResolvedValue({ label: "v2", number: 2 });
    mocks.rollbackProjectVersion.mockRejectedValue(
      new DeploymentActivationError("HQ_DEPLOYMENT_ACTIVATION_GUARD" as never, "Guarded."),
    );

    expect(
      await failure(
        run(releasesRollback, {
          project: "analytics",
          version: "v2",
          expectedRevision: "a".repeat(64),
          confirm: true,
        }),
      ),
    ).toBe("RELEASE_CHANGE_REFUSED");
  });
});

describe("drafts.promote", () => {
  beforeEach(() => vi.clearAllMocks());

  const input = {
    project: "analytics",
    draft: "00000000-0000-4000-8000-000000000001",
    releaseIdentity: "b".repeat(64),
    expectedRevision: "a".repeat(64),
    confirm: true,
  };

  it("publishes within the project and returns the new version", async () => {
    mocks.promoteDraft.mockResolvedValue({
      status: "activated",
      activation: {},
      draftArchived: true,
      version: { label: "v4" },
    });

    await expect(run(draftsPromote, input)).resolves.toEqual({
      status: "activated",
      version: "v4",
      draftArchived: true,
    });
    expect(mocks.promoteDraft).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project-id", organizationId: "organization-id" }),
    );
  });

  it.each([
    ["not-found", "DRAFT_NOT_FOUND"],
    ["release-changed", "RELEASE_MOVED"],
    ["base-changed", "RELEASE_MOVED"],
    ["held-measures", "DRAFT_NOT_READY"],
    ["empty", "DRAFT_NOT_READY"],
  ])("maps %s to %s", async (status, code) => {
    mocks.promoteDraft.mockResolvedValue({ status, issues: [], held: [], blockingReasons: [] });
    expect(await failure(run(draftsPromote, input))).toBe(code);
  });

  it("names each held measure and why, so the agent can fix them", async () => {
    mocks.promoteDraft.mockResolvedValue({
      status: "not-verified-subset",
      held: [{ dataset: "orders", measure: "revenue", reasons: ["Currency is unconfirmed."] }],
      blockingReasons: ["The draft changed since its last check."],
    });

    const error = (await run(draftsPromote, input).catch((caught: unknown) => caught)) as {
      code: string;
      issues: unknown;
    };
    expect(error.code).toBe("DRAFT_NOT_READY");
    expect(error.issues).toEqual([
      { path: "orders.revenue", message: "Currency is unconfirmed." },
      { path: "(draft)", message: "The draft changed since its last check." },
    ]);
  });
});
