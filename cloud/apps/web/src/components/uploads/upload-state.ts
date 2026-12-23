import {
  parseUploadHeader,
  uploadColumnNames,
  uploadFormatFor,
  uploadStructureMismatch,
} from "@hypequery/onboard-engine/csv-header";
import type { UploadLimits } from "@/lib/uploads/config";

/** Mirrors `CsvUploadStatus` in the schema, which components may not import. */
export type CsvUploadStatus =
  "awaiting_upload" | "queued" | "loading" | "loaded" | "failed" | "dropping" | "dropped";

/** Mirrors `CsvUploadColumnSummary`: one column of a loaded table. */
export type CsvUploadColumnSummary = {
  readonly name: string;
  readonly source: string;
  readonly type: string;
  readonly asText: boolean;
  readonly textReason?: string;
};

/** `GET /api/uploads`'s view of one file (`UploadView`). */
export type UploadedFile = {
  readonly id: string;
  /** `new` made `table`; `append` and `replace` loaded into it. */
  readonly mode: "new" | "append" | "replace";
  /** For an append or replace: the upload that owns `table`. */
  readonly targetUploadId: string | null;
  readonly status: CsvUploadStatus;
  readonly filename: string | null;
  readonly sizeBytes: number | null;
  readonly asText: boolean;
  readonly table: string | null;
  readonly columns: readonly CsvUploadColumnSummary[] | null;
  readonly rowCount: number | null;
  readonly error: { readonly code: string; readonly message: string } | null;
  readonly canRetryAsText: boolean;
  readonly createdAt: string;
  readonly loadedAt: string | null;
};

export type UploadList = { readonly uploads: UploadedFile[]; readonly connected: boolean };

/** The browser's part: the presigned POST, then `/complete`. */
export type PresignedPost = {
  readonly url: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly expiresAt: string;
};

const STATUS_LABELS: Record<CsvUploadStatus, string> = {
  awaiting_upload: "Uploading",
  queued: "Waiting to load",
  loading: "Loading",
  loaded: "Loaded",
  failed: "Didn't load",
  dropping: "Deleting",
  dropped: "Deleted",
};

export function uploadStatusLabel(status: CsvUploadStatus) {
  return STATUS_LABELS[status];
}

/** Statuses the server is still working on: the list polls while any is present. */
export function isUploadInFlight(status: CsvUploadStatus) {
  return status === "queued" || status === "loading" || status === "dropping";
}

export function shouldPoll(uploads: readonly Pick<UploadedFile, "status">[]) {
  return uploads.some((upload) => isUploadInFlight(upload.status));
}

/**
 * Why a column was kept as text, in plain English. The reasons are
 * `TextReason` in `@hypequery/onboard-engine/csv-mapping`.
 */
export function textReasonCopy(reason: string | undefined) {
  switch (reason) {
    case "unsupported-type":
      return "Its values don't fit a type the assistant can query, so they're kept as written.";
    case "leading-zero":
      return "Some values start with a zero, like a ZIP code or an ID, which a number would drop.";
    case "leading-plus":
      return "Some values start with a +, like a phone number, which a number would drop.";
    case "big-integer":
      return "Some numbers are too large to hold exactly, so they're kept as written.";
    case "ambiguous-date":
      return "Dates like 03/04/2026 could be day first or month first, so they're kept as written.";
    case "retry":
      return "The whole file was loaded as text after a value didn't fit its column.";
    default:
      return "Kept as written.";
  }
}

/**
 * A column's ClickHouse type as a reader would name it, without the Nullable
 * or LowCardinality wrappers every uploaded column has.
 */
export function friendlyColumnType(type: string) {
  let base = type.trim();
  for (let unwrapped = true; unwrapped;) {
    const match = /^(?:Nullable|LowCardinality)\((.*)\)$/.exec(base);
    unwrapped = Boolean(match);
    if (match) base = match[1]!.trim();
  }
  if (/^Bool(ean)?$/.test(base)) return "True/false";
  if (/^U?Int\d+$/.test(base)) return "Number";
  if (/^(Float\d+|Decimal)/.test(base)) return "Decimal";
  if (/^Date(32)?$/.test(base)) return "Date";
  if (/^DateTime/.test(base)) return "Date & time";
  if (/^(String|FixedString|Enum)/.test(base)) return "Text";
  return base;
}

export const ACCEPTED_EXTENSIONS = [".csv", ".tsv"] as const;
export const ACCEPT_ATTRIBUTE = ".csv,.tsv,text/csv,text/tab-separated-values";

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

export type FileCheck<T> = {
  readonly accepted: T[];
  readonly rejected: { readonly name: string; readonly reason: string }[];
};

/**
 * The checks the server makes again (decision 0023 §8), so a file that
 * can't upload says so before anything is sent. Project and daily quotas
 * are left to the server, which knows what's already there.
 */
export function checkFiles<T extends { readonly name: string; readonly size: number }>(
  files: readonly T[],
  limits: Pick<UploadLimits, "maxFileBytes" | "maxFilesPerUpload">,
): FileCheck<T> {
  const accepted: T[] = [];
  const rejected: { name: string; reason: string }[] = [];
  for (const file of files) {
    const lower = file.name.toLowerCase();
    if (!ACCEPTED_EXTENSIONS.some((extension) => lower.endsWith(extension))) {
      rejected.push({ name: file.name, reason: "Only .csv and .tsv files can be uploaded." });
    } else if (file.size === 0) {
      rejected.push({ name: file.name, reason: "The file is empty." });
    } else if (file.size > limits.maxFileBytes) {
      rejected.push({
        name: file.name,
        reason: `The file is over the ${formatBytes(limits.maxFileBytes)} limit.`,
      });
    } else if (accepted.length >= limits.maxFilesPerUpload) {
      rejected.push({
        name: file.name,
        reason: `Upload up to ${limits.maxFilesPerUpload} files at a time.`,
      });
    } else {
      accepted.push(file);
    }
  }
  return { accepted, rejected };
}

/** One file on its way from the browser to the bucket. */
export type Transfer = {
  readonly key: string;
  readonly name: string;
  readonly size: number;
  readonly phase: "starting" | "uploading" | "finishing" | "done" | "failed";
  readonly sent: number;
  readonly uploadId?: string;
  readonly error?: string;
};

export type TransferAction =
  | {
      readonly type: "start";
      readonly files: readonly { key: string; name: string; size: number }[];
    }
  | { readonly type: "uploading"; readonly key: string; readonly uploadId: string }
  | { readonly type: "progress"; readonly key: string; readonly sent: number }
  | { readonly type: "finishing"; readonly key: string }
  | { readonly type: "done"; readonly key: string }
  | { readonly type: "failed"; readonly key: string; readonly error: string }
  | { readonly type: "dismiss"; readonly key: string };

export function transfersReducer(
  state: readonly Transfer[],
  action: TransferAction,
): readonly Transfer[] {
  if (action.type === "start")
    return [
      ...state,
      ...action.files.map((file) => ({ ...file, phase: "starting" as const, sent: 0 })),
    ];
  if (action.type === "dismiss") return state.filter((transfer) => transfer.key !== action.key);
  return state.map((transfer) => {
    if (transfer.key !== action.key) return transfer;
    switch (action.type) {
      case "uploading":
        return { ...transfer, phase: "uploading", uploadId: action.uploadId };
      case "progress":
        return { ...transfer, sent: Math.min(transfer.size, Math.max(transfer.sent, action.sent)) };
      case "finishing":
        return { ...transfer, phase: "finishing", sent: transfer.size };
      case "done":
        return { ...transfer, phase: "done", sent: transfer.size };
      case "failed":
        return { ...transfer, phase: "failed", error: action.error };
    }
  });
}

/** Whole-number percent sent, for the progress bar. */
export function transferPercent(transfer: Pick<Transfer, "sent" | "size">) {
  if (transfer.size <= 0) return 0;
  return Math.min(100, Math.floor((transfer.sent / transfer.size) * 100));
}

/** How one file loads: into a new table, or into a table already uploaded. */
export type UploadChoice =
  { readonly mode: "new" } | { readonly mode: "append" | "replace"; readonly target: string };

/** Bytes read for the header row, as the ingest worker reads it. */
const HEADER_BYTES = 64 * 1024;

/**
 * The table columns a picked file will have, named exactly as the ingest
 * worker names them; null when its header can't be read here (the worker
 * then decides, as for any file).
 */
export async function readUploadColumns(
  file: Pick<File, "name" | "slice">,
): Promise<string[] | null> {
  const format = uploadFormatFor(file.name);
  if (!format) return null;
  try {
    const text = await file.slice(0, HEADER_BYTES).text();
    return uploadColumnNames(parseUploadHeader(text, format));
  } catch {
    return null;
  }
}

/**
 * Loaded tables with exactly these columns (in any order): the ones a file
 * can append to or replace.
 */
export function matchingTables(
  columns: readonly string[] | null,
  uploads: readonly UploadedFile[],
): UploadedFile[] {
  if (!columns?.length) return [];
  return uploads.filter(
    (upload) =>
      upload.mode === "new" &&
      upload.status === "loaded" &&
      upload.table !== null &&
      Boolean(upload.columns?.length) &&
      uploadStructureMismatch(
        columns,
        upload.columns!.map((column) => column.name),
      ) === null,
  );
}

/** What a file's row says about where its rows went. */
export function uploadModeLabel(upload: Pick<UploadedFile, "mode" | "table">) {
  if (upload.mode === "append") return upload.table ? `Added to ${upload.table}` : "Added rows";
  if (upload.mode === "replace") return upload.table ? `Replaced ${upload.table}` : "Replaced rows";
  return null;
}
