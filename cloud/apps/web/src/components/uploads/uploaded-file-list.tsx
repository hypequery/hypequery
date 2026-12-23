"use client";

import { useState } from "react";
import { RiArrowRightSLine as Chevron } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import {
  friendlyColumnType,
  textReasonCopy,
  uploadModeLabel,
  uploadStatusLabel,
  type UploadedFile,
} from "./upload-state";
import type { UploadsController } from "./use-uploads";

function ColumnSummary({ upload }: { upload: UploadedFile }) {
  const columns = upload.columns ?? [];
  const kept = columns.filter((column) => column.asText).length;
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="group -ml-2 mt-1 gap-1">
          <Chevron aria-hidden className="transition-transform group-data-[state=open]:rotate-90" />
          {columns.length} columns{kept ? `, ${kept} kept as text` : ""}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <dl className="mt-1 divide-y divide-border text-base">
          {columns.map((column) => (
            <div key={column.name} className="grid gap-1 py-2 sm:grid-cols-[180px_120px_1fr]">
              <dt className="break-all font-mono">{column.name}</dt>
              <dd className="text-text-dim" title={column.type}>
                {friendlyColumnType(column.type)}
              </dd>
              <dd className="text-muted-foreground">
                {column.asText ? textReasonCopy(column.textReason) : null}
              </dd>
            </div>
          ))}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Each uploaded file: its table, rows, columns and status, with retry and delete. */
export function UploadedFileList({
  uploads,
  className,
}: {
  uploads: UploadsController;
  className?: string;
}) {
  const [deleting, setDeleting] = useState<UploadedFile | null>(null);
  const [pending, setPending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [retryErrors, setRetryErrors] = useState<Record<string, string>>({});
  const files = (uploads.list?.uploads ?? []).filter(
    (upload) => upload.status !== "awaiting_upload" && upload.status !== "dropped",
  );
  if (!files.length) return null;

  async function retry(id: string) {
    setRetrying(id);
    const error = await uploads.retryAsText(id);
    setRetryErrors((previous) => {
      const next = { ...previous };
      if (error) next[id] = error;
      else delete next[id];
      return next;
    });
    setRetrying(null);
  }

  return (
    <>
      <ul className={cn("divide-y divide-border rounded-lg border border-border", className)}>
        {files.map((upload) => (
          <li key={upload.id} className="px-4 py-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-base font-medium">{upload.filename ?? "Untitled"}</p>
                <p className="text-base text-muted-foreground">
                  {uploadStatusLabel(upload.status)}
                  {uploadModeLabel(upload) ? (
                    ` · ${uploadModeLabel(upload)}`
                  ) : upload.table ? (
                    <>
                      {" · "}
                      <span className="font-mono">{upload.table}</span>
                    </>
                  ) : null}
                  {upload.rowCount !== null ? ` · ${upload.rowCount.toLocaleString()} rows` : null}
                  {upload.asText ? " · loaded as text" : null}
                </p>
              </div>
              {upload.status !== "dropping" && upload.status !== "loading" ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setDeleteError(null);
                    setDeleting(upload);
                  }}
                >
                  Delete
                </Button>
              ) : null}
            </div>
            {upload.status === "loaded" && upload.columns?.length ? (
              <ColumnSummary upload={upload} />
            ) : null}
            {upload.status === "failed" && upload.error ? (
              <div className="mt-2 space-y-2">
                <p className="text-base text-destructive">{upload.error.message}</p>
                {upload.canRetryAsText ? (
                  <div className="flex items-center gap-3">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      loading={retrying === upload.id}
                      loadingText="Loading as text…"
                      onClick={() => void retry(upload.id)}
                    >
                      Load as text
                    </Button>
                    <span className="text-base text-muted-foreground">
                      Every column is kept as written; the assistant can still read it.
                    </span>
                  </div>
                ) : null}
                {retryErrors[upload.id] ? (
                  <p className="text-base text-destructive">{retryErrors[upload.id]}</p>
                ) : null}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={Boolean(deleting)}
        title={deleting && deleting.mode !== "new" ? "Remove this file?" : "Delete this file?"}
        description={
          deleting && deleting.mode !== "new"
            ? deleting.status === "loaded"
              ? `It leaves the list. The rows it loaded stay in ${deleting.table}; delete that table's own file to remove them.`
              : "It leaves the list and won't load."
            : deleting?.table
              ? `The table ${deleting.table} and its data, including rows other files appended to it, are deleted from the hosted store. Datasets that read it stop working.`
              : "The file and anything loaded from it are deleted from the hosted store."
        }
        error={deleteError}
        confirmLabel="Delete file"
        pendingLabel="Deleting…"
        destructive
        pending={pending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (!deleting) return;
          setPending(true);
          void uploads.remove(deleting.id).then((error) => {
            setPending(false);
            setDeleteError(error);
            if (!error) setDeleting(null);
          });
        }}
      />
    </>
  );
}
