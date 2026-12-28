"use client";

import type { ReactNode } from "react";
import { Button } from "./button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./dialog";
import { ErrorNotice } from "./error-notice";

/**
 * A dialog that asks before an action: a title, what will happen, the
 * action's failure if it failed, then Cancel and the action. While the action
 * runs (`pending`) the dialog stays open: Cancel, Escape and clicking outside
 * do nothing until it ends.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  error,
  confirmLabel,
  pendingLabel,
  destructive = false,
  pending,
  confirmDisabled = false,
  onConfirm,
  onCancel,
  children,
}: {
  open: boolean;
  title: ReactNode;
  description: ReactNode;
  /** Why the action failed, shown above the buttons. */
  error?: string | null;
  confirmLabel: ReactNode;
  /** The action's label while it runs, e.g. "Deleting…". */
  pendingLabel: string;
  destructive?: boolean;
  pending: boolean;
  /** The action can't run, e.g. nothing is ready. */
  confirmDisabled?: boolean;
  onConfirm: () => void;
  /** Cancel, Escape or clicking outside, when nothing is running. */
  onCancel: () => void;
  /** More to read before deciding, under the description. */
  children?: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
        {error ? <ErrorNotice message={error} /> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="button"
            variant={destructive ? "destructive" : "default"}
            size="sm"
            disabled={confirmDisabled}
            loading={pending}
            loadingText={pendingLabel}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
