"use client";
import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DataModelSkeleton } from "@/components/datasets/data-model-skeleton";
import { DataModelTable } from "@/components/datasets/data-model-table";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { useLoaded } from "@/lib/client/use-loaded";
import { loadArchivedDraft, reopenDraft } from "@/lib/deployments/client/draft-archive";
import type { DraftSummary } from "@/lib/deployments/drafts";

export function ArchivedDraftDialog({
  draft,
  canManage,
  onClose,
}: {
  draft: DraftSummary | null;
  canManage: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={Boolean(draft)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="flex h-[85vh] max-w-6xl flex-col p-0">
        {draft ? (
          <ArchiveContent key={draft.id} draft={draft} canManage={canManage} onClose={onClose} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ArchiveContent({
  draft,
  canManage,
  onClose,
}: {
  draft: DraftSummary;
  canManage: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const archive = useLoaded(
    useCallback(() => loadArchivedDraft(draft.id), [draft.id]),
    { fallback: "Could not read the archive." },
  );
  const snapshot = archive.data;
  const reopening = useAsyncAction({ fallback: "Could not reopen the draft." });
  const reopen = () =>
    reopening.run(async () => {
      const href = await reopenDraft(draft.id, snapshot);
      onClose();
      router.push(href);
      router.refresh();
    });
  return (
    <>
      <DialogHeader className="shrink-0 border-b border-border px-5 py-4 pr-14">
        <DialogTitle>Archived draft · {draft.name}</DialogTitle>
        <DialogDescription>
          Saved model. Reopen restores editing; Published stays live. An older base must be updated
          before publishing again.
        </DialogDescription>
      </DialogHeader>
      {archive.error ? (
        <ErrorNotice
          message={archive.error}
          onRetry={() => void archive.reload()}
          className="px-5"
        />
      ) : null}
      {reopening.error ? <ErrorNotice message={reopening.error} className="px-5" /> : null}
      {snapshot ? (
        <DataModelTable
          datasets={snapshot.contract.datasets}
          draft={{ name: draft.name }}
          versionLabel={`Archived ${draft.name}`}
          codeManaged={draft.source === "code"}
        />
      ) : !archive.error ? (
        <DataModelSkeleton />
      ) : (
        <div className="flex-1" />
      )}
      <div className="flex shrink-0 justify-end gap-2 border-t border-border px-5 py-3">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Close
        </Button>
        {canManage ? (
          <Button
            type="button"
            size="sm"
            disabled={!snapshot}
            loading={reopening.running}
            loadingText="Reopening…"
            onClick={() => void reopen()}
          >
            Reopen draft
          </Button>
        ) : null}
      </div>
    </>
  );
}
