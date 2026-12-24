"use client";
import { useEffect, useState } from "react";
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
import {
  loadArchivedDraft,
  reopenDraft,
  type ArchivedDraftSnapshot,
} from "../../lib/deployments/client/draft-archive";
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
  const [snapshot, setSnapshot] = useState<ArchivedDraftSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void loadArchivedDraft(draft.id)
      .then((result) => {
        if (active) setSnapshot(result);
      })
      .catch((failure) => {
        if (active)
          setError(failure instanceof Error ? failure.message : "Could not read the archive.");
      });
    return () => {
      active = false;
    };
  }, [draft.id]);
  const reopen = async () => {
    if (!snapshot || busy) return;
    setBusy(true);
    setError(null);
    try {
      const href = await reopenDraft(draft.id, snapshot);
      onClose();
      router.push(href);
      router.refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not reopen the draft.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <DialogHeader className="shrink-0 border-b border-border px-5 py-4 pr-14">
        <DialogTitle>Archived draft · {draft.name}</DialogTitle>
        <DialogDescription>
          Saved model. Reopen restores editing; Published stays live. An older base must be updated
          before publishing again.
        </DialogDescription>
      </DialogHeader>
      {error ? <ErrorNotice message={error} className="px-5" /> : null}
      {snapshot ? (
        <DataModelTable
          datasets={snapshot.contract.datasets}
          draft={{ name: draft.name }}
          versionLabel={`Archived ${draft.name}`}
          codeManaged={draft.source === "code"}
        />
      ) : !error ? (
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
            loading={busy}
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
