import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  current: vi.fn(),
  history: vi.fn(),
  readVerifiedStoredDeploymentRelease: vi.fn(),
  select: vi.fn(),
}));

vi.mock("drizzle-orm", () => ({
  and: (...values: unknown[]) => values,
  or: (...values: unknown[]) => values,
  desc: (value: unknown) => value,
  eq: (...values: unknown[]) => values,
  sql: () => "sourceRevision",
}));
vi.mock("@/db", () => ({
  db: { select: mocks.select },
}));
vi.mock("@/db/schema", () => ({
  deploymentDrafts: {
    id: "draftId",
    name: "draftName",
    baseRevision: "baseRevision",
    projectId: "draftProjectId",
    latestReleaseIdentity: "latestReleaseIdentity",
  },
  deploymentBundles: {
    identity: "bundleIdentity",
    manifest: "manifest",
  },
  deploymentOperations: {
    projectId: "operationProjectId",
    releaseIdentity: "operationReleaseIdentity",
    startedAt: "operationStartedAt",
    updatedAt: "operationUpdatedAt",
    status: "operationStatus",
  },
  deploymentReleases: {
    bundleIdentity: "releaseBundleIdentity",
    createdAt: "releaseCreatedAt",
    projectId: "releaseProjectId",
    identity: "releaseIdentity",
  },
}));
vi.mock("@/lib/control-plane/postgres", () => ({
  postgresDeploymentActivationRegistry: {
    current: mocks.current,
    history: mocks.history,
  },
  readVerifiedStoredDeploymentRelease: mocks.readVerifiedStoredDeploymentRelease,
}));
vi.mock("@/lib/deployments/overview", () => ({
  visibleReleaseInProject: (projectId: string) => ["visible", projectId],
}));
vi.mock("@/lib/datasets/source", () => ({
  sourceSnapshotFromBundle: () => null,
}));

import { getDatasetInventory } from "./overview";

const target = {
  project: "acme:analytics",
  environment: "production",
};
const activeIdentity = "a".repeat(64);
const requestedIdentity = "b".repeat(64);
const operationOnlyIdentity = "c".repeat(64);

function queryResult<T>(rows: T[]) {
  const promise = Promise.resolve(rows);
  const query = {
    from: vi.fn(),
    innerJoin: vi.fn(),
    leftJoin: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn(),
    then: promise.then.bind(promise),
  };
  query.from.mockReturnValue(query);
  query.innerJoin.mockReturnValue(query);
  query.leftJoin.mockReturnValue(query);
  query.where.mockReturnValue(query);
  query.orderBy.mockReturnValue(query);
  return query;
}

function releaseRows() {
  return [
    {
      releaseIdentity: requestedIdentity,
      createdAt: new Date("2026-08-01T11:00:00.000Z"),
      releaseSource: "code",
      revision: {
        commit: "1".repeat(40),
        branch: "feature/source-selector",
        dirty: true,
      },
    },
    {
      releaseIdentity: activeIdentity,
      createdAt: new Date("2026-08-01T10:00:00.000Z"),
      releaseSource: "chat",
      revision: null,
    },
  ];
}

function storedRelease(releaseIdentity: string, datasetName: string) {
  return {
    releaseIdentity,
    bundle: {
      manifest: { source: undefined },
      contract: { datasets: [{ name: datasetName }] },
    },
  };
}

function arrangeQueries(
  releases: unknown[] = releaseRows(),
  operations = [
    {
      releaseIdentity: requestedIdentity,
      status: "live",
      errorMessage: null,
      startedAt: new Date("2026-08-01T11:05:00.000Z"),
      updatedAt: new Date(),
    },
    {
      releaseIdentity: operationOnlyIdentity,
      status: "uploading",
      errorMessage: null,
      startedAt: new Date("2026-08-01T12:00:00.000Z"),
      updatedAt: new Date(),
    },
  ] as unknown[],
) {
  mocks.select
    .mockReturnValueOnce(queryResult(releases))
    .mockReturnValueOnce(queryResult(operations));
}

describe("dataset workspace overview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.current.mockResolvedValue({
      releaseIdentity: activeIdentity,
      revision: "d".repeat(64),
    });
    mocks.history.mockResolvedValue([
      { releaseIdentity: requestedIdentity },
      { releaseIdentity: activeIdentity },
    ]);
    mocks.readVerifiedStoredDeploymentRelease.mockImplementation(async (releaseIdentity: string) =>
      storedRelease(
        releaseIdentity,
        releaseIdentity === activeIdentity ? "active_orders" : "requested_orders",
      ),
    );
  });

  it("defaults to the live release and returns lean selector metadata", async () => {
    arrangeQueries();

    const workspace = await getDatasetInventory("project-id", target);

    expect(workspace).toMatchObject({
      activeReleaseIdentity: activeIdentity,
      activeRevision: "d".repeat(64),
      requestedReleaseNotFound: false,
      hasOperationInProgress: true,
      viewing: {
        releaseIdentity: activeIdentity,
        isLive: true,
        wasActive: true,
        datasetNames: ["active_orders"],
        datasets: [{ name: "active_orders" }],
        releaseSource: "chat",
      },
    });
    expect(workspace.releases).toHaveLength(2);
    expect(workspace.releases[0]).toMatchObject({
      releaseIdentity: requestedIdentity,
      createdAt: "2026-08-01T11:05:00.000Z",
      isLive: false,
      wasActive: true,
      releaseSource: "code",
      revision: {
        branch: "feature/source-selector",
        commit: "1".repeat(40),
        dirty: true,
      },
    });
    expect(
      workspace.releases.some((release) => release.releaseIdentity === operationOnlyIdentity),
    ).toBe(false);
    expect(mocks.readVerifiedStoredDeploymentRelease).toHaveBeenCalledOnce();
    expect(mocks.readVerifiedStoredDeploymentRelease).toHaveBeenCalledWith(activeIdentity);
  });

  it("loads a requested release that belongs to the environment", async () => {
    arrangeQueries();

    const workspace = await getDatasetInventory("project-id", target, requestedIdentity);

    expect(workspace.viewing).toMatchObject({
      releaseIdentity: requestedIdentity,
      isLive: false,
      wasActive: true,
      datasetNames: ["requested_orders"],
      releaseSource: "code",
    });
    expect(workspace.requestedReleaseNotFound).toBe(false);
    expect(mocks.readVerifiedStoredDeploymentRelease).toHaveBeenCalledWith(requestedIdentity);
  });

  it.each(["not-an-identity", "f".repeat(64)])(
    "does not read malformed or foreign requested identity %s",
    async (requestedRelease) => {
      arrangeQueries();

      const workspace = await getDatasetInventory("project-id", target, requestedRelease);

      expect(workspace.viewing?.releaseIdentity).toBe(activeIdentity);
      expect(workspace.requestedReleaseNotFound).toBe(true);
      expect(mocks.readVerifiedStoredDeploymentRelease).toHaveBeenCalledOnce();
      expect(mocks.readVerifiedStoredDeploymentRelease).toHaveBeenCalledWith(activeIdentity);
      expect(mocks.readVerifiedStoredDeploymentRelease).not.toHaveBeenCalledWith(requestedRelease);
    },
  );

  it("falls back to live when a requested non-live release fails verification", async () => {
    arrangeQueries();
    mocks.readVerifiedStoredDeploymentRelease.mockImplementation(async (releaseIdentity: string) =>
      releaseIdentity === activeIdentity
        ? storedRelease(activeIdentity, "active_orders")
        : undefined,
    );

    const workspace = await getDatasetInventory("project-id", target, requestedIdentity);

    expect(workspace.requestedReleaseNotFound).toBe(true);
    expect(workspace.viewing?.releaseIdentity).toBe(activeIdentity);
    expect(mocks.readVerifiedStoredDeploymentRelease.mock.calls).toEqual([
      [requestedIdentity],
      [activeIdentity],
    ]);
  });

  it("preserves the active-release verification invariant", async () => {
    arrangeQueries();
    mocks.readVerifiedStoredDeploymentRelease.mockResolvedValue(undefined);

    await expect(getDatasetInventory("project-id", target)).rejects.toThrow(
      "The active deployment release could not be verified.",
    );
  });

  it("rejects an active release that is not scoped to the environment", async () => {
    arrangeQueries([], []);

    await expect(getDatasetInventory("project-id", target)).rejects.toThrow(
      "The active deployment release could not be verified.",
    );
    expect(mocks.readVerifiedStoredDeploymentRelease).not.toHaveBeenCalled();
  });

  it("shows the newest stored release when no deployment is live", async () => {
    arrangeQueries();
    mocks.current.mockResolvedValue(undefined);
    mocks.history.mockResolvedValue([]);

    const workspace = await getDatasetInventory("project-id", target);

    expect(workspace.activeReleaseIdentity).toBeNull();
    expect(workspace.activeRevision).toBeNull();
    expect(workspace.viewing).toMatchObject({
      releaseIdentity: requestedIdentity,
      isLive: false,
      wasActive: false,
    });
  });

  it("shows a saved draft without requiring a live deployment", async () => {
    const draftRows = [
      {
        ...releaseRows()[0]!,
        draftId: "draft-id",
        draftName: "sales-model",
        draftBaseRevision: null,
      },
    ];
    arrangeQueries(draftRows, []);
    mocks.current.mockResolvedValue(undefined);
    mocks.history.mockResolvedValue([]);

    const workspace = await getDatasetInventory("project-id", target);
    expect(workspace.viewing).toMatchObject({
      releaseIdentity: requestedIdentity,
      isLive: false,
      draft: { id: "draft-id", name: "sales-model", stale: false },
      datasets: [{ name: "requested_orders" }],
    });
    expect(workspace.releases[0]?.draft?.name).toBe("sales-model");
  });

  it("allows selecting a saved draft alongside a live release and marks a stale base", async () => {
    arrangeQueries(
      [
        {
          ...releaseRows()[0]!,
          draftId: "draft-id",
          draftName: "sales-model",
          draftBaseRevision: null,
        },
        releaseRows()[1]!,
      ],
      [],
    );
    const workspace = await getDatasetInventory("project-id", target, requestedIdentity);
    expect(workspace.viewing?.draft).toEqual({ id: "draft-id", name: "sales-model", stale: true });
    expect(workspace.requestedReleaseNotFound).toBe(false);
    expect(workspace.activeReleaseIdentity).toBe(activeIdentity);
  });

  it("does not report an abandoned operation as in progress, nor a superseded one as live", async () => {
    arrangeQueries(releaseRows(), [
      {
        releaseIdentity: activeIdentity,
        status: "live",
        errorMessage: null,
        startedAt: new Date("2026-08-01T10:00:00.000Z"),
        updatedAt: new Date(),
      },
      {
        releaseIdentity: operationOnlyIdentity,
        status: "validating",
        errorMessage: null,
        startedAt: new Date("2026-08-01T12:00:00.000Z"),
        updatedAt: new Date(Date.now() - 60 * 60_000),
      },
    ]);
    const workspace = await getDatasetInventory("project-id", target);
    expect(workspace.hasOperationInProgress).toBe(false);
    expect(workspace.activeOperationIsLive).toBe(true);

    // The requested release's operation reached live, but it is no longer current.
    arrangeQueries();
    mocks.current.mockResolvedValue({ releaseIdentity: activeIdentity, revision: "d".repeat(64) });
    expect((await getDatasetInventory("project-id", target)).activeOperationIsLive).toBe(false);
  });

  it("returns the existing empty state when the target has no stored releases", async () => {
    arrangeQueries(
      [],
      [
        {
          releaseIdentity: operationOnlyIdentity,
          status: "failed",
          startedAt: new Date("2026-08-01T12:00:00.000Z"),
        },
      ],
    );
    mocks.current.mockResolvedValue(undefined);
    mocks.history.mockResolvedValue([]);

    const workspace = await getDatasetInventory("project-id", target);

    expect(workspace).toMatchObject({
      activeReleaseIdentity: null,
      activeRevision: null,
      viewing: null,
      releases: [],
      requestedReleaseNotFound: false,
      hasOperationInProgress: false,
    });
    expect(mocks.readVerifiedStoredDeploymentRelease).not.toHaveBeenCalled();
  });
});
