import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  recordAuditEvent: vi.fn(),
  recordOnboardingEvent: vi.fn(),
  refreshUndraftedSchemas: vi.fn(),
  getClickHouseConnection: vi.fn(),
  saveUploadConnection: vi.fn(),
  sealUploadReaderSecret: vi.fn(),
  presignUpload: vi.fn(),
  store: {
    getProjectUpload: vi.fn(),
    getUploadTarget: vi.fn(),
    hasPendingProjectDrop: vi.fn(),
    insertUploadsWithinLimits: vi.fn(),
    listProjectUploads: vi.fn(),
    markUploadsSynced: vi.fn(),
    organizationDailyUsage: vi.fn(),
    pendingIntoTarget: vi.fn(),
    pickUploadStore: vi.fn(),
    projectReaderCredential: vi.fn(),
    projectUploadUsage: vi.fn(),
    transitionUpload: vi.fn(),
    unsyncedLoadedUploads: vi.fn(),
    uploadStoreHost: vi.fn(),
  },
}));

vi.mock("@/lib/audit/store", () => ({ recordAuditEvent: mocks.recordAuditEvent }));
vi.mock("@/lib/onboarding/store", () => ({ recordOnboardingEvent: mocks.recordOnboardingEvent }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  refreshUndraftedSchemas: mocks.refreshUndraftedSchemas,
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  getClickHouseConnection: mocks.getClickHouseConnection,
  saveUploadConnection: mocks.saveUploadConnection,
  sealUploadReaderSecret: mocks.sealUploadReaderSecret,
}));
vi.mock("./presign", () => ({ presignUpload: mocks.presignUpload }));
vi.mock("./store", () => mocks.store);

import { DEFAULT_UPLOAD_LIMITS, type UploadConfiguration } from "./config";
import {
  completeUpload,
  createUploads,
  deleteUpload,
  listUploads,
  retryUploadAsText,
  uploadRequestProblem,
  type UploadScope,
} from "./service";

const PROJECT = "018f2c6e-7b1a-7d90-8123-456789abcdef";
const scope = {
  organizationId: "org-1",
  user: { id: "user-1", email: "a@example.com" },
  target: { project: { id: PROJECT, slug: "p" } },
} as unknown as UploadScope;
const configuration: UploadConfiguration = {
  provider: "s3",
  bucket: "bucket",
  region: "eu-west-1",
  postExpiresSeconds: 600,
  limits: DEFAULT_UPLOAD_LIMITS,
};
const MB = 1024 * 1024;

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "upload-1",
    mode: "new",
    targetUploadId: null,
    status: "loaded",
    filename: "orders.csv",
    format: "CSV",
    sizeBytes: 10,
    asText: false,
    tableName: "orders",
    columns: [],
    rowCount: 3,
    errorCode: null,
    errorMessage: null,
    objectKey: null,
    createdAt: new Date("2026-11-20T00:00:00Z"),
    loadedAt: new Date("2026-11-20T00:01:00Z"),
    connectionSyncedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getClickHouseConnection.mockResolvedValue(null);
  mocks.store.hasPendingProjectDrop.mockResolvedValue(false);
  mocks.store.pendingIntoTarget.mockResolvedValue({ append: 0, replace: 0 });
  mocks.store.projectUploadUsage.mockResolvedValue({ tables: 0, bytes: 0 });
  mocks.store.organizationDailyUsage.mockResolvedValue({ files: 0, bytes: 0 });
  mocks.store.pickUploadStore.mockResolvedValue({ id: "store-a", host: "https://store:8443" });
  mocks.store.projectReaderCredential.mockResolvedValue(null);
  mocks.sealUploadReaderSecret.mockResolvedValue({
    id: `clickhouse-credentials:upload-reader-${PROJECT}`,
    values: {},
    updates: {},
  });
  mocks.store.insertUploadsWithinLimits.mockResolvedValue(true);
  mocks.presignUpload.mockImplementation(async (_c, key: string) => ({
    url: "https://bucket.s3",
    fields: { key },
    expiresAt: "2026-11-20T00:10:00Z",
  }));
  mocks.refreshUndraftedSchemas.mockResolvedValue(0);
});

describe("upload request limits", () => {
  it("needs a target for an append or replace, and none for a new table", () => {
    const limits = DEFAULT_UPLOAD_LIMITS;
    expect(
      uploadRequestProblem([{ name: "a.csv", size: 1, mode: "append" }], limits),
    ).toMatchObject({
      code: "invalid-target",
    });
    expect(
      uploadRequestProblem([{ name: "a.csv", size: 1, mode: "new", target: "t" }], limits),
    ).toMatchObject({ code: "invalid-target" });
  });

  it("replaces a table with one file and nothing else for it", () => {
    const limits = DEFAULT_UPLOAD_LIMITS;
    expect(
      uploadRequestProblem(
        [
          { name: "a.csv", size: 1, mode: "replace", target: "t" },
          { name: "b.csv", size: 1, mode: "append", target: "t" },
        ],
        limits,
      ),
    ).toMatchObject({ code: "replace-conflict" });
    expect(
      uploadRequestProblem(
        [
          { name: "a.csv", size: 1, mode: "replace", target: "t" },
          { name: "b.csv", size: 1, mode: "append", target: "u" },
        ],
        limits,
      ),
    ).toBeNull();
  });

  const limits = DEFAULT_UPLOAD_LIMITS;
  it("refuses no files, too many files, other formats, empty and oversized files", () => {
    expect(uploadRequestProblem([], limits)?.code).toBe("no-files");
    expect(
      uploadRequestProblem(
        Array.from({ length: 11 }, (_, i) => ({ name: `${i}.csv`, size: 1 })),
        limits,
      )?.code,
    ).toBe("too-many-files");
    expect(uploadRequestProblem([{ name: "a.xlsx", size: 1 }], limits)?.code).toBe(
      "unsupported-format",
    );
    expect(uploadRequestProblem([{ name: "a.csv.gz", size: 1 }], limits)?.code).toBe(
      "unsupported-format",
    );
    expect(uploadRequestProblem([{ name: "a.csv", size: 0 }], limits)?.code).toBe("empty-file");
    const tooLarge = uploadRequestProblem([{ name: "a.csv", size: 100 * MB + 1 }], limits);
    expect(tooLarge).toMatchObject({ code: "file-too-large", httpStatus: 413 });
    expect(uploadRequestProblem([{ name: "a.tsv", size: 100 * MB }], limits)).toBeNull();
  });
});

describe("creating uploads", () => {
  it("is off without a bucket", async () => {
    const outcome = await createUploads(scope, [{ name: "a.csv", size: 1 }], null);
    expect(outcome).toMatchObject({ status: "failed", httpStatus: 503, code: "uploads-disabled" });
  });

  it("refuses a project that reads its own ClickHouse", async () => {
    mocks.getClickHouseConnection.mockResolvedValue({ origin: "customer" });
    const outcome = await createUploads(scope, [{ name: "a.csv", size: 1 }], configuration);
    expect(outcome).toMatchObject({ httpStatus: 409, code: "customer-connection" });
  });

  it("refuses while the project's data is being dropped", async () => {
    mocks.store.hasPendingProjectDrop.mockResolvedValue(true);
    const outcome = await createUploads(scope, [{ name: "a.csv", size: 1 }], configuration);
    expect(outcome).toMatchObject({ httpStatus: 409, code: "dropping" });
  });

  it("enforces the project's table and size caps", async () => {
    mocks.store.projectUploadUsage.mockResolvedValue({ tables: 20, bytes: 0 });
    expect(await createUploads(scope, [{ name: "a.csv", size: 1 }], configuration)).toMatchObject({
      httpStatus: 409,
      code: "table-limit",
    });
    mocks.store.projectUploadUsage.mockResolvedValue({ tables: 1, bytes: 1024 * MB });
    expect(await createUploads(scope, [{ name: "a.csv", size: 1 }], configuration)).toMatchObject({
      httpStatus: 413,
      code: "project-size-limit",
    });
  });

  it("enforces the organisation's daily quota", async () => {
    mocks.store.organizationDailyUsage.mockResolvedValue({ files: 50, bytes: 0 });
    expect(await createUploads(scope, [{ name: "a.csv", size: 1 }], configuration)).toMatchObject({
      httpStatus: 429,
      code: "daily-quota",
    });
    mocks.store.organizationDailyUsage.mockResolvedValue({ files: 0, bytes: 2048 * MB });
    expect(await createUploads(scope, [{ name: "a.csv", size: 1 }], configuration)).toMatchObject({
      httpStatus: 429,
      code: "daily-quota",
    });
  });

  it("answers 503 when no store has room", async () => {
    mocks.store.pickUploadStore.mockResolvedValue(null);
    expect(await createUploads(scope, [{ name: "a.csv", size: 1 }], configuration)).toMatchObject({
      httpStatus: 503,
      code: "no-store",
    });
  });

  it("seals a new reader password and passes the worker only its salted hash", async () => {
    const outcome = await createUploads(
      scope,
      [
        { name: "orders.csv", size: 10 },
        { name: "items.tsv", size: 20 },
      ],
      configuration,
    );
    expect(outcome.status).toBe("created");
    expect(mocks.sealUploadReaderSecret).toHaveBeenCalledOnce();
    const [organizationId, projectId, password] = mocks.sealUploadReaderSecret.mock.calls[0]!;
    expect([organizationId, projectId]).toEqual(["org-1", PROJECT]);
    const insert = mocks.store.insertUploadsWithinLimits.mock.calls[0]![0];
    // The new reader's secret is written with the rows, under the same locks.
    expect(insert).toMatchObject({
      organizationId: "org-1",
      projectId: PROJECT,
      limits: DEFAULT_UPLOAD_LIMITS,
      reader: {
        secretId: `clickhouse-credentials:upload-reader-${PROJECT}`,
        sealed: { values: {} },
      },
    });
    const rows = insert.rows;
    expect(rows).toHaveLength(2);
    for (const inserted of rows) {
      expect(inserted).toMatchObject({
        organizationId: "org-1",
        projectId: PROJECT,
        storeId: "store-a",
        kind: "load",
        status: "awaiting_upload",
        readerSecretId: `clickhouse-credentials:upload-reader-${PROJECT}`,
      });
      expect(inserted.readerPasswordSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(inserted)).not.toContain(password);
      expect(inserted.objectKey).toBe(
        `uploads/${PROJECT}/${inserted.id}.${inserted.format.toLowerCase()}`,
      );
    }
    expect(rows[1].format).toBe("TSV");
    expect(mocks.recordAuditEvent).toHaveBeenCalledTimes(2);
    expect(mocks.recordAuditEvent.mock.calls[0]![0]).toMatchObject({
      action: "upload.created",
      projectId: PROJECT,
      metadata: { filename: "orders.csv", sizeBytes: 10 },
    });
  });

  it("loads an append or replace into its target's table, counting no new table", async () => {
    const TARGET = "11111111-2222-4333-8444-555555555555";
    mocks.store.getUploadTarget.mockResolvedValue({ id: TARGET, tableName: "orders" });
    // The project is at its table cap: appends still fit.
    mocks.store.projectUploadUsage.mockResolvedValue({
      tables: DEFAULT_UPLOAD_LIMITS.maxTablesPerProject,
      bytes: 0,
    });
    const outcome = await createUploads(
      scope,
      [
        { name: "march.csv", size: 10, mode: "append", target: TARGET },
        { name: "april.csv", size: 10, mode: "append", target: TARGET },
      ],
      configuration,
    );
    expect(outcome.status).toBe("created");
    expect(mocks.store.getUploadTarget).toHaveBeenCalledExactlyOnceWith(PROJECT, TARGET);
    const rows = mocks.store.insertUploadsWithinLimits.mock.calls[0]![0].rows;
    for (const inserted of rows) {
      expect(inserted).toMatchObject({
        // Its own kind, which an older ingest worker never leases.
        kind: "load_into",
        mode: "append",
        targetUploadId: TARGET,
      });
      // And no table name, which that worker would rebuild or drop.
      expect(inserted).not.toHaveProperty("tableName");
    }
    expect(mocks.recordAuditEvent.mock.calls[0]![0]).toMatchObject({
      metadata: { mode: "append", table: "orders" },
    });
  });

  it("refuses a replace while another file is going into the table, and anything during a replace", async () => {
    // The uploader sends one file per request, so the request alone can't tell.
    const target = "11111111-2222-4333-8444-555555555555";
    mocks.store.getUploadTarget.mockResolvedValue({ id: target, tableName: "orders" });
    const send = (mode: "append" | "replace") =>
      createUploads(scope, [{ name: "march.csv", size: 10, mode, target }], configuration);

    mocks.store.pendingIntoTarget.mockResolvedValue({ append: 1, replace: 0 });
    expect(await send("replace")).toMatchObject({ httpStatus: 409, code: "replace-conflict" });
    // Appends queue behind each other; they don't conflict.
    expect(await send("append")).toMatchObject({ status: "created" });

    mocks.store.pendingIntoTarget.mockResolvedValue({ append: 0, replace: 1 });
    expect(await send("append")).toMatchObject({ httpStatus: 409, code: "replace-conflict" });
    expect(await send("replace")).toMatchObject({ httpStatus: 409, code: "replace-conflict" });
    expect(mocks.store.insertUploadsWithinLimits).toHaveBeenCalledTimes(1);
    expect(mocks.store.pendingIntoTarget).toHaveBeenCalledWith(PROJECT, target);
  });

  it("refuses a target that isn't a loaded table of this project", async () => {
    mocks.store.getUploadTarget.mockResolvedValue(null);
    expect(
      await createUploads(
        scope,
        [
          {
            name: "march.csv",
            size: 10,
            mode: "replace",
            target: "11111111-2222-4333-8444-555555555555",
          },
        ],
        configuration,
      ),
    ).toMatchObject({ httpStatus: 409, code: "target-missing" });
    expect(mocks.store.insertUploadsWithinLimits).not.toHaveBeenCalled();
  });

  it("reuses the project's reader", async () => {
    mocks.store.projectReaderCredential.mockResolvedValue({
      sha256: "a".repeat(64),
      salt: "b".repeat(32),
      secretId: "secret",
    });
    await createUploads(scope, [{ name: "a.csv", size: 1 }], configuration);
    expect(mocks.sealUploadReaderSecret).not.toHaveBeenCalled();
    const insert = mocks.store.insertUploadsWithinLimits.mock.calls[0]![0];
    expect(insert.rows[0]).toMatchObject({
      readerPasswordSha256: "a".repeat(64),
      readerSecretId: "secret",
    });
    expect(insert.reader.sealed).toBeUndefined();
  });

  it("reads the usage again when a parallel request took the room under the lock", async () => {
    mocks.store.insertUploadsWithinLimits.mockResolvedValueOnce(false);
    mocks.store.projectUploadUsage
      .mockResolvedValueOnce({ tables: 19, bytes: 0 })
      .mockResolvedValueOnce({ tables: 20, bytes: 0 });
    expect(await createUploads(scope, [{ name: "a.csv", size: 1 }], configuration)).toMatchObject({
      httpStatus: 409,
      code: "table-limit",
    });
    expect(mocks.presignUpload).not.toHaveBeenCalled();
  });

  it("reuses the reader a parallel first upload minted", async () => {
    mocks.store.insertUploadsWithinLimits.mockResolvedValueOnce(false);
    mocks.store.projectReaderCredential.mockResolvedValueOnce(null).mockResolvedValueOnce({
      sha256: "a".repeat(64),
      salt: "b".repeat(32),
      secretId: `clickhouse-credentials:upload-reader-${PROJECT}`,
    });
    const outcome = await createUploads(scope, [{ name: "a.csv", size: 1 }], configuration);
    expect(outcome.status).toBe("created");
    expect(mocks.sealUploadReaderSecret).toHaveBeenCalledOnce();
    const second = mocks.store.insertUploadsWithinLimits.mock.calls[1]![0];
    expect(second.reader.sealed).toBeUndefined();
    expect(second.rows[0]).toMatchObject({ readerPasswordSha256: "a".repeat(64) });
  });

  it("gives up after a second refusal", async () => {
    mocks.store.insertUploadsWithinLimits.mockResolvedValue(false);
    expect(await createUploads(scope, [{ name: "a.csv", size: 1 }], configuration)).toMatchObject({
      httpStatus: 409,
      code: "conflict",
    });
  });
});

describe("one upload", () => {
  it("queues a file once it is in S3, only from awaiting_upload", async () => {
    mocks.store.transitionUpload.mockResolvedValue(true);
    mocks.store.getProjectUpload.mockResolvedValue(row({ status: "queued" }));
    expect(await completeUpload(scope, "upload-1")).toMatchObject({ status: "ok" });
    expect(mocks.store.transitionUpload).toHaveBeenCalledWith(
      PROJECT,
      "upload-1",
      ["awaiting_upload"],
      { status: "queued" },
    );
  });

  it("answers 404 for another project's upload (scoped by project)", async () => {
    mocks.store.transitionUpload.mockResolvedValue(false);
    mocks.store.getProjectUpload.mockResolvedValue(null);
    expect(await completeUpload(scope, "other")).toMatchObject({ httpStatus: 404 });
    expect(await deleteUpload(scope, "other")).toMatchObject({ httpStatus: 404 });
    expect(await retryUploadAsText(scope, "other")).toMatchObject({ httpStatus: 404 });
    expect(mocks.store.getProjectUpload).toHaveBeenCalledWith(PROJECT, "other");
  });

  it("deletes a loaded file through the worker and audits it", async () => {
    mocks.store.getProjectUpload.mockResolvedValue(row());
    mocks.store.transitionUpload.mockResolvedValue(true);
    expect(await deleteUpload(scope, "upload-1")).toEqual({ status: "ok" });
    expect(mocks.store.transitionUpload.mock.calls[0]![3]).toMatchObject({ status: "dropping" });
    expect(mocks.recordAuditEvent.mock.calls[0]![0]).toMatchObject({
      action: "upload.deleted",
      metadata: { filename: "orders.csv", table: "orders" },
    });
  });

  it("drops a file that never reached S3 straight away", async () => {
    mocks.store.getProjectUpload.mockResolvedValue(row({ status: "awaiting_upload" }));
    mocks.store.transitionUpload.mockResolvedValue(true);
    await deleteUpload(scope, "upload-1");
    expect(mocks.store.transitionUpload.mock.calls[0]![3]).toEqual({ status: "dropped" });
  });

  it("won't delete while loading", async () => {
    mocks.store.getProjectUpload.mockResolvedValue(row({ status: "loading" }));
    expect(await deleteUpload(scope, "upload-1")).toMatchObject({ httpStatus: 409 });
  });

  it("retries only a failed file whose object is still there, once, as text", async () => {
    mocks.store.getProjectUpload.mockResolvedValue(row({ status: "loaded" }));
    expect(await retryUploadAsText(scope, "upload-1")).toMatchObject({ httpStatus: 409 });
    mocks.store.getProjectUpload.mockResolvedValue(
      row({ status: "failed", objectKey: null, errorCode: "value-mismatch" }),
    );
    expect(await retryUploadAsText(scope, "upload-1")).toMatchObject({ httpStatus: 409 });
    mocks.store.getProjectUpload.mockResolvedValue(
      row({ status: "failed", objectKey: "k", errorCode: "value-mismatch" }),
    );
    mocks.store.transitionUpload.mockResolvedValue(true);
    expect(await retryUploadAsText(scope, "upload-1")).toMatchObject({ status: "ok" });
    expect(mocks.store.transitionUpload.mock.calls[0]![3]).toMatchObject({
      status: "queued",
      asText: true,
      attempts: 0,
    });
    expect(mocks.recordAuditEvent.mock.calls[0]![0].action).toBe("upload.retried");
  });
});

describe("listing uploads", () => {
  it("saves the upload connection when the first file loads, then rescans", async () => {
    mocks.store.unsyncedLoadedUploads.mockResolvedValue([
      { id: "upload-1", storeId: "store-a", readerSecretId: "secret" },
    ]);
    mocks.store.uploadStoreHost.mockResolvedValue("https://store:8443");
    mocks.saveUploadConnection.mockResolvedValue(true);
    mocks.store.getProjectUpload.mockResolvedValue(row());
    mocks.store.listProjectUploads.mockResolvedValue([row({ objectKey: "hidden" })]);
    mocks.getClickHouseConnection
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ origin: "upload" });

    const result = await listUploads(scope);
    expect(mocks.saveUploadConnection).toHaveBeenCalledWith(PROJECT, {
      host: "https://store:8443",
      database: "up_018f2c6e7b1a7d908123456789abcdef",
      username: "up_018f2c6e7b1a7d908123456789abcdef",
      credentialsSecretId: "secret",
    });
    expect(mocks.store.markUploadsSynced).toHaveBeenCalledWith(["upload-1"]);
    expect(mocks.recordOnboardingEvent).toHaveBeenCalledWith("org-1", {
      step: "clickhouse",
      event: "completed",
    });
    expect(mocks.refreshUndraftedSchemas).toHaveBeenCalled();
    expect(mocks.recordAuditEvent.mock.calls[0]![0].action).toBe("upload.loaded");
    expect(result.connected).toBe(true);
    expect(JSON.stringify(result)).not.toContain("hidden");
  });

  it("only rescans for later files", async () => {
    mocks.store.unsyncedLoadedUploads.mockResolvedValue([
      { id: "upload-2", storeId: "store-a", readerSecretId: "secret" },
    ]);
    mocks.getClickHouseConnection.mockResolvedValue({ origin: "upload" });
    mocks.store.getProjectUpload.mockResolvedValue(row({ id: "upload-2" }));
    mocks.store.listProjectUploads.mockResolvedValue([]);
    await listUploads(scope);
    expect(mocks.saveUploadConnection).not.toHaveBeenCalled();
    expect(mocks.recordOnboardingEvent).not.toHaveBeenCalled();
    expect(mocks.refreshUndraftedSchemas).toHaveBeenCalled();
  });

  it("never touches a customer connection", async () => {
    mocks.store.unsyncedLoadedUploads.mockResolvedValue([
      { id: "upload-1", storeId: "store-a", readerSecretId: "secret" },
    ]);
    mocks.getClickHouseConnection.mockResolvedValue({ origin: "customer" });
    mocks.store.listProjectUploads.mockResolvedValue([]);
    const result = await listUploads(scope);
    expect(mocks.saveUploadConnection).not.toHaveBeenCalled();
    expect(mocks.store.markUploadsSynced).not.toHaveBeenCalled();
    expect(result.connected).toBe(false);
  });
});
