"use client";
import { ErrorNotice } from "@/components/ui/error-notice";
import type { GateIssue } from "@/lib/semantic-draft/checks/gate-types";

/** A conflicting edit, the latest error, and validation issues no open row shows. */
export function DraftEditorAlerts({
  stale,
  error,
  saveError,
  validationError,
  issues,
  canRetryValidation,
  onRetryValidation,
}: {
  stale: boolean;
  error?: string | null;
  saveError?: string;
  validationError?: string;
  issues: readonly GateIssue[];
  canRetryValidation: boolean;
  onRetryValidation: () => void;
}) {
  return (
    <>
      {stale ? (
        <ErrorNotice
          message="The assistant changed this draft while you had unsaved edits here. Reload the table to see the latest version; that discards your edits, so copy anything you want to keep."
          className="border-b border-border px-4 py-3"
        />
      ) : null}
      {error || saveError || validationError ? (
        <ErrorNotice
          message={(error ?? saveError ?? validationError)!}
          onRetry={
            validationError && !saveError && !stale && canRetryValidation
              ? onRetryValidation
              : undefined
          }
          className="px-4 py-2"
        />
      ) : null}
      {issues.length ? (
        <ul
          aria-label="Dataset validation errors"
          className="max-h-40 overflow-auto px-4 py-2 text-base text-destructive"
        >
          {issues.map((issue, i) => (
            <li key={i}>{issue.message}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
