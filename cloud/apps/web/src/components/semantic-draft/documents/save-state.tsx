"use client";
import type { AutosaveStatus } from "./use-profile-autosave";
import { ErrorNotice } from "@/components/ui/error-notice";

/** A quiet "Saving… / Saved" marker, with a retry when a save failed. */
export function SaveState({ status, onRetry }: { status: AutosaveStatus; onRetry: () => void }) {
  if (status.kind === "error") return <ErrorNotice message={status.message} onRetry={onRetry} />;
  if (status.kind === "idle") return null;
  return (
    <span role="status" aria-live="polite" className="text-base text-text-dim">
      {status.kind === "saving" ? "Saving…" : "Saved"}
    </span>
  );
}
