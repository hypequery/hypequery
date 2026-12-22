import { randomUUID } from "node:crypto";

import { uploadFormatFor } from "@hypequery/onboard-engine/csv-mapping";
import {
  newUploadReaderPassword,
  uploadDatabaseName,
  uploadReaderPasswordHash,
} from "@hypequery/onboard-engine/upload-store";

import { userActor } from "@/lib/audit/events";
import { recordAuditEvent } from "@/lib/audit/store";
import {
  getClickHouseConnection,
  saveUploadConnection,
  sealUploadReaderSecret,
  type SealedUploadReaderSecret,
} from "@/lib/clickhouse/connection-store";
import { recordOnboardingEvent } from "@/lib/onboarding/store";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { refreshUndraftedSchemas } from "@/lib/semantic-draft/draft/store";

import { uploadConfiguration, type UploadConfiguration } from "./config";
import { presignUpload, type PresignedUpload } from "./presign";
import { wakeIngest } from "./wake-ingest";
import {
  getProjectUpload,
  getUploadTarget,
  pendingIntoTarget,
  hasPendingProjectDrop,
  insertUploadsWithinLimits,
  listProjectUploads,
  markUploadsSynced,
  organizationDailyUsage,
  pickUploadStore,
  projectReaderCredential,
  projectUploadUsage,
  transitionUpload,
  unsyncedLoadedUploads,
  uploadStoreHost,
  type NewUploadRow,
  type UploadRow,
} from "./store";

/**
 * Decision 0023: uploads for the dashboard's routes. The caller has
 * authenticated the member, checked `connection:manage` and resolved the
 * project; these functions take the project explicitly.
 */
export type UploadScope = {
  readonly organizationId: string;
  readonly user: { readonly id: string; readonly email: string };
  readonly target: ProvisionedDeploymentTarget;
};

export type UploadFailure = {
  readonly status: "failed";
  /** The HTTP status the route answers with. */
  readonly httpStatus: 400 | 403 | 404 | 409 | 413 | 429 | 503;
  readonly code: string;
  readonly message: string;
};

function failure(
  httpStatus: UploadFailure["httpStatus"],
  code: string,
  message: string,
): UploadFailure {
  return { status: "failed", httpStatus, code, message };
}

/** What a file looks like to the browser: never the object key or reader secret. */
export type UploadView = {
  readonly id: string;
  /** `new` made `table`; `append` and `replace` loaded into it. */
  readonly mode: UploadRow["mode"];
  /** For an append or replace: the upload that owns `table`. */
  readonly targetUploadId: string | null;
  readonly status: UploadRow["status"];
  readonly filename: string | null;
  readonly sizeBytes: number | null;
  readonly asText: boolean;
  readonly table: string | null;
  readonly columns: UploadRow["columns"];
  readonly rowCount: number | null;
  readonly error: { readonly code: string; readonly message: string } | null;
  /** A failed file can load again as text while its object is still in the bucket. */
  readonly canRetryAsText: boolean;
  readonly createdAt: string;
  readonly loadedAt: string | null;
};

export function uploadView(row: UploadRow): UploadView {
  return {
    id: row.id,
    mode: row.mode,
    targetUploadId: row.targetUploadId,
    status: row.status,
    filename: row.filename,
    sizeBytes: row.sizeBytes,
    asText: row.asText,
    table: row.tableName,
    columns: row.columns,
    rowCount: row.rowCount,
    error:
      row.status === "failed"
        ? {
            code: row.errorCode ?? "failed",
            message: row.errorMessage ?? "The file didn't load.",
          }
        : null,
    // An append or replace reads the file with its table's types, never as text.
    canRetryAsText:
      row.mode === "new" && row.status === "failed" && Boolean(row.objectKey) && !row.asText,
    createdAt: row.createdAt.toISOString(),
    loadedAt: row.loadedAt?.toISOString() ?? null,
  };
}

/**
 * One file to upload. `mode` defaults to `new`; `append` and `replace` name
 * `target`, the loaded upload whose table the file loads into. The worker
 * checks the file's columns match that table's.
 */
export type UploadFileRequest = {
  readonly name: string;
  readonly size: number;
  readonly mode?: "new" | "append" | "replace";
  readonly target?: string;
};

const MAX_FILENAME = 200;

function megabytes(bytes: number) {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

/** Checks one upload request against the per-file and per-request limits. */
export function uploadRequestProblem(
  files: readonly UploadFileRequest[],
  limits: UploadConfiguration["limits"],
): UploadFailure | null {
  if (files.length === 0) return failure(400, "no-files", "Choose at least one file.");
  if (files.length > limits.maxFilesPerUpload) {
    return failure(
      400,
      "too-many-files",
      `Upload at most ${limits.maxFilesPerUpload} files at a time.`,
    );
  }
  for (const file of files) {
    if (!file.name || file.name.length > MAX_FILENAME || !uploadFormatFor(file.name)) {
      return failure(400, "unsupported-format", "Upload .csv or .tsv files with a header row.");
    }
    if (!Number.isSafeInteger(file.size) || file.size <= 0) {
      return failure(400, "empty-file", `${file.name} is empty.`);
    }
    if (file.size > limits.maxFileBytes) {
      return failure(
        413,
        "file-too-large",
        `${file.name} is larger than ${megabytes(limits.maxFileBytes)}.`,
      );
    }
    if ((file.mode ?? "new") === "new" ? file.target !== undefined : !file.target) {
      return failure(400, "invalid-target", "Choose which table to add the file to.");
    }
  }
  // A replace swaps a table's rows: anything else loading into it at once
  // would land before or after it unpredictably.
  const replaced = new Set(files.filter((file) => file.mode === "replace").map((f) => f.target));
  const intoReplaced = files.filter((file) => file.target && replaced.has(file.target)).length;
  if (intoReplaced > replaced.size) {
    return failure(
      400,
      "replace-conflict",
      "Replace a table with one file at a time, without other files for it.",
    );
  }
  return null;
}

type UploadInsertRow = NewUploadRow & { id: string; filename: string; objectKey: string };

export type CreatedUpload = {
  readonly id: string;
  readonly filename: string;
  readonly post: PresignedUpload;
};

/** Checks every limit, then returns one presigned POST per file. */
export async function createUploads(
  scope: UploadScope,
  files: readonly UploadFileRequest[],
  configuration: UploadConfiguration | null = uploadConfiguration(),
): Promise<{ readonly status: "created"; readonly uploads: CreatedUpload[] } | UploadFailure> {
  if (!configuration) {
    return failure(503, "uploads-disabled", "File uploads aren't available here.");
  }
  const problem = uploadRequestProblem(files, configuration.limits);
  if (problem) return problem;

  const projectId = scope.target.project.id;
  const connection = await getClickHouseConnection(scope.organizationId, projectId);
  if (connection && connection.origin !== "upload") {
    return failure(
      409,
      "customer-connection",
      "This project reads your own ClickHouse. Create a new project to upload files.",
    );
  }
  if (await hasPendingProjectDrop(projectId)) {
    return failure(
      409,
      "dropping",
      "This project's uploaded data is being deleted. Try again soon.",
    );
  }

  const targets = new Map<string, string>();
  for (const id of new Set(files.flatMap((file) => (file.target ? [file.target] : [])))) {
    const target = await getUploadTarget(projectId, id);
    if (!target) {
      return failure(
        409,
        "target-missing",
        "The table to add to isn't loaded any more. Refresh and try again.",
      );
    }
    targets.set(id, target.tableName);
    // The same rule as within one request (`uploadRequestProblem`), against
    // files sent before this one: which of a replace and another file lands
    // first is decided by upload speed, and the replace would wipe the other
    // while its row still says it loaded.
    const pending = await pendingIntoTarget(projectId, id);
    const replacing = files.some((file) => file.target === id && file.mode === "replace");
    if (pending.replace > 0 || (replacing && pending.append > 0)) {
      return failure(
        409,
        "replace-conflict",
        pending.replace > 0
          ? `Table ${target.tableName} is being replaced. Wait for that file to finish loading, then try again.`
          : `Another file is still loading into table ${target.tableName}. Wait for it to finish, then replace the table.`,
      );
    }
  }

  const { limits } = configuration;
  const newTables = files.filter((file) => (file.mode ?? "new") === "new").length;
  const requestedBytes = files.reduce((sum, file) => sum + file.size, 0);
  // The checks below give the member the right message; the insert repeats
  // them under advisory locks, so parallel requests can't both pass. If it
  // refuses, the next round reads the usage (and reader) the other one left.
  let created: { rows: UploadInsertRow[]; storeId: string } | null = null;
  for (let round = 0; round < 2 && !created; round += 1) {
    const usage = await projectUploadUsage(projectId);
    if (newTables > 0 && usage.tables + newTables > limits.maxTablesPerProject) {
      return failure(
        409,
        "table-limit",
        `A project holds at most ${limits.maxTablesPerProject} uploaded tables. Delete one first.`,
      );
    }
    if (usage.bytes + requestedBytes > limits.maxProjectBytes) {
      return failure(
        413,
        "project-size-limit",
        `A project holds at most ${megabytes(limits.maxProjectBytes)} of uploads.`,
      );
    }
    const daily = await organizationDailyUsage(scope.organizationId);
    if (
      daily.files + files.length > limits.dailyFilesPerOrganization ||
      daily.bytes + requestedBytes > limits.dailyBytesPerOrganization
    ) {
      return failure(429, "daily-quota", "Your organisation has reached today's upload limit.");
    }

    const store = await pickUploadStore(projectId);
    if (!store) {
      return failure(503, "no-store", "Uploads are at capacity. Try again later.");
    }

    // One reader per project: reuse it, or seal a new password and pass the
    // worker only its salted hash (decision 0023 §5). A new one is written
    // only with these rows, under the project's lock.
    let reader: {
      sha256: string;
      salt: string;
      secretId: string;
      sealed?: SealedUploadReaderSecret;
    } | null = await projectReaderCredential(projectId);
    if (!reader) {
      const password = newUploadReaderPassword();
      const sealed = await sealUploadReaderSecret(scope.organizationId, projectId, password);
      reader = { ...uploadReaderPasswordHash(password), secretId: sealed.id, sealed };
    }

    const rows: UploadInsertRow[] = files.map((file) => {
      const id = randomUUID();
      const format = uploadFormatFor(file.name)!;
      const mode = file.mode ?? "new";
      return {
        id,
        organizationId: scope.organizationId,
        projectId,
        storeId: store.id,
        // An append or replace is its own kind and names no table: an ingest
        // worker from before append and replace never leases it, and has no table to
        // rebuild or drop if it meets one (`csv_upload_mode_check`).
        kind: mode === "new" ? "load" : "load_into",
        mode,
        ...(mode === "new" ? {} : { targetUploadId: file.target! }),
        status: "awaiting_upload",
        filename: file.name,
        format,
        sizeBytes: file.size,
        objectKey: `uploads/${projectId}/${id}.${format.toLowerCase()}`,
        readerPasswordSha256: reader.sha256,
        readerPasswordSalt: reader.salt,
        readerSecretId: reader.secretId,
        createdByUserId: scope.user.id,
      };
    });
    const kept = await insertUploadsWithinLimits({
      organizationId: scope.organizationId,
      projectId,
      rows,
      limits,
      reader: { sha256: reader.sha256, secretId: reader.secretId, sealed: reader.sealed },
    });
    if (kept) created = { rows, storeId: store.id };
  }
  if (!created) {
    return failure(409, "conflict", "Other uploads to this project changed it. Try again.");
  }
  const { rows, storeId } = created;

  const uploads: CreatedUpload[] = [];
  for (const row of rows) {
    const post = await presignUpload(configuration, row.objectKey, row.sizeBytes!);
    uploads.push({ id: row.id, filename: row.filename, post });
    await recordAuditEvent({
      organizationId: scope.organizationId,
      projectId,
      actor: userActor(scope.user.id),
      action: "upload.created",
      targetType: "csv_upload",
      targetId: row.id,
      metadata: {
        filename: row.filename,
        sizeBytes: row.sizeBytes!,
        store: storeId,
        mode: row.mode ?? "new",
        // The table an append or replace goes into; a new file has none yet.
        ...(row.targetUploadId ? { table: targets.get(row.targetUploadId)! } : {}),
      },
    });
  }
  return { status: "created", uploads };
}

/** The browser's POST to the bucket succeeded: hand the file to the worker. */
export async function completeUpload(
  scope: UploadScope,
  id: string,
): Promise<{ readonly status: "ok"; readonly upload: UploadView } | UploadFailure> {
  const projectId = scope.target.project.id;
  const moved = await transitionUpload(projectId, id, ["awaiting_upload"], { status: "queued" });
  if (moved) void wakeIngest();
  const row = await getProjectUpload(projectId, id);
  if (!row || row.status === "dropped") return failure(404, "not-found", "No such upload.");
  if (!moved && row.status === "awaiting_upload") {
    return failure(409, "conflict", "The upload changed. Refresh and try again.");
  }
  return { status: "ok", upload: uploadView(row) };
}

/** Deletes a file and, once the worker drops it, its table. */
export async function deleteUpload(
  scope: UploadScope,
  id: string,
): Promise<{ readonly status: "ok" } | UploadFailure> {
  const projectId = scope.target.project.id;
  const row = await getProjectUpload(projectId, id);
  if (!row || row.status === "dropped") return failure(404, "not-found", "No such upload.");
  if (row.status === "loading") {
    return failure(409, "loading", "This file is loading. Delete it once it finishes.");
  }
  if (row.status !== "dropping") {
    // Nothing reached the worker yet: the lifecycle rule removes any object.
    const moved =
      row.status === "awaiting_upload"
        ? await transitionUpload(projectId, id, ["awaiting_upload"], { status: "dropped" })
        : await transitionUpload(projectId, id, ["queued", "loaded", "failed"], {
            status: "dropping",
            nextAttemptAt: new Date(),
          });
    if (!moved) return failure(409, "conflict", "The upload changed. Refresh and try again.");
    if (row.status !== "awaiting_upload") void wakeIngest();
    await recordAuditEvent({
      organizationId: scope.organizationId,
      projectId,
      actor: userActor(scope.user.id),
      action: "upload.deleted",
      targetType: "csv_upload",
      targetId: id,
      metadata: { filename: row.filename, table: row.tableName },
    });
  }
  return { status: "ok" };
}

/** Loads a failed file again with every column as text. */
export async function retryUploadAsText(
  scope: UploadScope,
  id: string,
): Promise<{ readonly status: "ok"; readonly upload: UploadView } | UploadFailure> {
  const projectId = scope.target.project.id;
  const row = await getProjectUpload(projectId, id);
  if (!row || row.status === "dropped") return failure(404, "not-found", "No such upload.");
  if (row.mode !== "new" || row.status !== "failed" || !row.objectKey || row.asText) {
    return failure(
      409,
      "not-retryable",
      row.status === "failed"
        ? "This file can't be loaded again. Upload it again instead."
        : "Only a file that failed to load can be retried.",
    );
  }
  const moved = await transitionUpload(projectId, id, ["failed"], {
    status: "queued",
    asText: true,
    attempts: 0,
    errorCode: null,
    errorMessage: null,
    nextAttemptAt: new Date(),
  });
  if (!moved) return failure(409, "conflict", "The upload changed. Refresh and try again.");
  void wakeIngest();
  await recordAuditEvent({
    organizationId: scope.organizationId,
    projectId,
    actor: userActor(scope.user.id),
    action: "upload.retried",
    targetType: "csv_upload",
    targetId: id,
    metadata: { filename: row.filename },
  });
  const updated = await getProjectUpload(projectId, id);
  return { status: "ok", upload: uploadView(updated!) };
}

/**
 * The project's files. Also saves the upload connection once the first file
 * has loaded, and rescans the schema for every later one, so the next step
 * sees the new tables without the worker ever writing the app's state beyond its
 * jobs.
 */
export async function listUploads(scope: UploadScope): Promise<{
  readonly uploads: UploadView[];
  readonly connected: boolean;
}> {
  const projectId = scope.target.project.id;
  await syncLoadedUploads(scope);
  const [rows, connection] = await Promise.all([
    listProjectUploads(projectId),
    getClickHouseConnection(scope.organizationId, projectId),
  ]);
  return { uploads: rows.map(uploadView), connected: connection?.origin === "upload" };
}

export async function syncLoadedUploads(scope: UploadScope) {
  const projectId = scope.target.project.id;
  const loaded = await unsyncedLoadedUploads(projectId);
  if (!loaded.length) return;
  const existing = await getClickHouseConnection(scope.organizationId, projectId);
  if (existing && existing.origin !== "upload") return;
  let saved = false;
  if (!existing) {
    const first = loaded.find((row) => row.readerSecretId);
    const host = first && (await uploadStoreHost(first.storeId));
    if (!first?.readerSecretId || !host) return;
    const database = uploadDatabaseName(projectId);
    saved = await saveUploadConnection(projectId, {
      host,
      database,
      username: database,
      credentialsSecretId: first.readerSecretId,
    });
  }
  await markUploadsSynced(loaded.map((row) => row.id));
  for (const row of loaded) {
    const view = await getProjectUpload(projectId, row.id);
    await recordAuditEvent({
      organizationId: scope.organizationId,
      projectId,
      actor: userActor(scope.user.id),
      action: "upload.loaded",
      targetType: "csv_upload",
      targetId: row.id,
      metadata: {
        filename: view?.filename ?? null,
        table: view?.tableName ?? null,
        rows: view?.rowCount ?? null,
      },
    });
  }
  if (saved) {
    await recordOnboardingEvent(scope.organizationId, { step: "clickhouse", event: "completed" });
  }
  // Setup reads the schema stored with the draft; new tables must replace it.
  await refreshUndraftedSchemas(scope.target, scope.user.id).catch(() => 0);
}
