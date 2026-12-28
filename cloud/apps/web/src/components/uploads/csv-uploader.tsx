"use client";

import { Fragment, useRef, useState, type DragEvent } from "react";
import { RiUploadCloud2Line as UploadIcon } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { UploadLimits } from "@/lib/uploads/config";
import {
  ACCEPT_ATTRIBUTE,
  checkFiles,
  formatBytes,
  matchingTables,
  readUploadColumns,
  transferPercent,
  type Transfer,
  type UploadChoice,
  type UploadedFile,
} from "./upload-state";
import type { UploadsController } from "./use-uploads";

const PHASE_LABELS: Record<Transfer["phase"], string> = {
  starting: "Starting…",
  uploading: "Uploading",
  finishing: "Finishing…",
  done: "Uploaded",
  failed: "Didn't upload",
};

/** A file shaped like a table already uploaded, waiting for where its rows go. */
type Placement = { readonly key: string; readonly file: File; readonly matches: UploadedFile[] };

/**
 * A drop zone and file picker, then each file's progress to the bucket. A
 * file with the same columns as a loaded table first asks whether to append
 * to it, replace its rows, or make a new table.
 */
export function CsvUploader({
  uploads,
  limits,
  className,
}: {
  uploads: UploadsController;
  limits: UploadLimits;
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [rejected, setRejected] = useState<{ name: string; reason: string }[]>([]);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [placements, setPlacements] = useState<Placement[]>([]);
  const [replacing, setReplacing] = useState<{
    placement: Placement;
    target: UploadedFile;
  } | null>(null);
  const busy = uploads.transfers.some(
    (transfer) => transfer.phase === "starting" || transfer.phase === "uploading",
  );

  async function choose(files: readonly File[]) {
    const checked = checkFiles(files, limits);
    setRejected(checked.rejected);
    setRequestError(null);
    const loaded = uploads.list?.uploads ?? [];
    const columns = await Promise.all(checked.accepted.map((file) => readUploadColumns(file)));
    const batch = Date.now().toString(36);
    const direct: File[] = [];
    const ask: Placement[] = [];
    checked.accepted.forEach((file, index) => {
      const matches = matchingTables(columns[index] ?? null, loaded);
      if (matches.length) ask.push({ key: `${batch}-${index}`, file, matches });
      else direct.push(file);
    });
    if (ask.length) setPlacements((previous) => [...previous, ...ask]);
    if (direct.length) setRequestError(await uploads.upload(direct));
  }

  function dismissPlacement(key: string) {
    setPlacements((previous) => previous.filter((placement) => placement.key !== key));
  }

  async function place(placement: Placement, choice: UploadChoice) {
    dismissPlacement(placement.key);
    setRequestError(await uploads.upload([placement.file], [choice]));
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (!busy) void choose(Array.from(event.dataTransfer.files));
  }

  return (
    <div className={className}>
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cn(
          "flex flex-col items-center gap-3 rounded-lg border border-dashed border-border-strong px-4 py-8 text-center",
          dragging && "border-accent bg-accent/5",
        )}
      >
        <UploadIcon aria-hidden className="size-5 text-text-dim" />
        <div>
          <p className="text-base font-medium">Drop CSV or TSV files here</p>
          <p className="mt-1 text-base text-muted-foreground">
            Each file needs a header row. Up to {limits.maxFilesPerUpload} files at a time,{" "}
            {formatBytes(limits.maxFileBytes)} each.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          Choose files
        </Button>
        <Input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT_ATTRIBUTE}
          aria-label="Choose CSV files"
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            void choose(files);
          }}
        />
      </div>
      {requestError ? <ErrorNotice message={requestError} className="mt-3" /> : null}
      {rejected.length ? (
        <Callout variant="warning" className="mt-3">
          <ul className="space-y-1">
            {rejected.map((file) => (
              <li key={file.name}>
                <span className="font-medium">{file.name}</span>: {file.reason}
              </li>
            ))}
          </ul>
        </Callout>
      ) : null}
      {placements.length ? (
        <ul className="mt-3 space-y-2" aria-label="Files matching an uploaded table">
          {placements.map((placement) => (
            <li key={placement.key} className="rounded-md border border-border px-3 py-3">
              <p className="text-base">
                <span className="font-medium">{placement.file.name}</span> has the same columns as{" "}
                {placement.matches.length === 1 ? (
                  <>
                    table <span className="font-mono">{placement.matches[0]!.table}</span>
                  </>
                ) : (
                  `${placement.matches.length} uploaded tables`
                )}
                . Add its rows to a table, or keep it separate?
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {placement.matches.map((target) => (
                  <Fragment key={target.id}>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void place(placement, { mode: "append", target: target.id })}
                    >
                      Append to {target.table}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setReplacing({ placement, target })}
                    >
                      Replace {target.table}
                    </Button>
                  </Fragment>
                ))}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void place(placement, { mode: "new" })}
                >
                  New table
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => dismissPlacement(placement.key)}
                >
                  Cancel
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <ConfirmDialog
        open={Boolean(replacing)}
        title={replacing ? `Replace the rows of ${replacing.target.table}?` : "Replace rows?"}
        description={
          replacing
            ? `${replacing.target.rowCount !== null ? `Its ${replacing.target.rowCount.toLocaleString()} rows are` : "Its rows are"} swapped for the rows in ${replacing.placement.file.name}. Datasets that read ${replacing.target.table} then see only the new rows. This can't be undone.`
            : ""
        }
        confirmLabel="Replace rows"
        pendingLabel="Starting…"
        destructive
        pending={false}
        onCancel={() => setReplacing(null)}
        onConfirm={() => {
          const chosen = replacing;
          setReplacing(null);
          if (chosen) void place(chosen.placement, { mode: "replace", target: chosen.target.id });
        }}
      />
      {uploads.transfers.some((transfer) => transfer.phase !== "done") ? (
        <ul className="mt-3 space-y-2" aria-label="Files uploading">
          {uploads.transfers
            .filter((transfer) => transfer.phase !== "done")
            .map((transfer) => (
              <li key={transfer.key} className="rounded-md border border-border px-3 py-2">
                <div className="flex items-center justify-between gap-3 text-base">
                  <span className="min-w-0 truncate font-medium">{transfer.name}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {PHASE_LABELS[transfer.phase]}
                    {transfer.phase === "uploading" ? ` ${transferPercent(transfer)}%` : null}
                  </span>
                </div>
                {transfer.phase === "failed" ? (
                  <div className="mt-1 flex items-center justify-between gap-3">
                    <p className="text-base text-destructive">{transfer.error}</p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => uploads.dismissTransfer(transfer.key)}
                    >
                      Dismiss
                    </Button>
                  </div>
                ) : (
                  <progress
                    aria-label={`${transfer.name} upload progress`}
                    value={transfer.sent}
                    max={Math.max(1, transfer.size)}
                    className="mt-2 h-2 w-full"
                  />
                )}
              </li>
            ))}
        </ul>
      ) : null}
    </div>
  );
}
