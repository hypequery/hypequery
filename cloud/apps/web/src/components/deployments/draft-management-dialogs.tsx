"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { DraftSummary } from "@/lib/deployments/drafts";
import { announceDraftsChanged } from "@/lib/client/drafts-refresh";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";

const FAILED = "Something went wrong. Try again.";

export function RenameDialog({
  draft,
  onClose,
  onDone,
}: {
  draft: DraftSummary | null;
  onClose: () => void;
  onDone: () => void;
}) {
  return (
    <Dialog open={draft !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        {draft ? (
          <RenameForm key={draft.id} draft={draft} onClose={onClose} onDone={onDone} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({
  draft,
  onClose,
  onDone,
}: {
  draft: DraftSummary;
  onClose: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState(draft.name);
  const renaming = useAsyncAction({ fallback: FAILED });
  const { error, running: pending } = renaming;

  function submit(event: React.FormEvent) {
    event.preventDefault();
    void renaming.run(async () => {
      await requestJson(`/api/drafts/${draft.id}`, withJson("PATCH", { name }), {
        fallback: FAILED,
      });
      announceDraftsChanged();
      onDone();
    });
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Rename draft</DialogTitle>
        <DialogDescription>The staging URL does not change.</DialogDescription>
      </DialogHeader>
      <Input
        value={name}
        onChange={(event) => setName(event.target.value)}
        aria-label="Draft name"
        aria-invalid={error ? true : undefined}
        autoFocus
      />
      {error ? <ErrorNotice message={error} /> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" size="sm" loading={pending} loadingText="Renaming…">
          Rename
        </Button>
      </div>
    </form>
  );
}

export function DeleteDialog({
  draft,
  onClose,
  onDone,
}: {
  draft: DraftSummary | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const deleting = useAsyncAction({ fallback: FAILED });
  const { error, running: pending } = deleting;

  function remove() {
    if (!draft) return;
    return deleting.run(async () => {
      await requestJson(`/api/drafts/${draft.id}`, { method: "DELETE" }, { fallback: FAILED });
      announceDraftsChanged();
      onDone();
    });
  }
  // A failure belongs to the draft it was for, not the next one opened.
  const close = () => {
    deleting.reset();
    onClose();
  };

  return (
    <ConfirmDialog
      open={draft !== null}
      title="Delete draft"
      description={
        <>
          Delete <code className="font-mono text-foreground">{draft?.name}</code>? Its staging URL
          stops working immediately. Production is not affected.
        </>
      }
      error={error}
      confirmLabel="Delete"
      pendingLabel="Deleting…"
      destructive
      pending={pending}
      onConfirm={() => void remove()}
      onCancel={close}
    />
  );
}
