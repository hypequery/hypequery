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
import { useAsyncAction } from "@/lib/client/use-async-action";

const FAILED = "Something went wrong. Try again.";

/** Throws the server's reason (or a network failure) so the action shows it. */
async function send(url: string, method: "PATCH" | "DELETE", body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.ok) return;
  const result = (await response.json().catch(() => ({}))) as { error?: string };
  throw new Error(result.error ?? FAILED);
}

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
      await send(`/api/drafts/${draft.id}`, "PATCH", { name });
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
      await send(`/api/drafts/${draft.id}`, "DELETE");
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
