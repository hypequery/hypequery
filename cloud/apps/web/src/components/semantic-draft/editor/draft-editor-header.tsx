"use client";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { WorkspaceHeaderContent } from "@/components/app/workspace-header";
import type { GateResult } from "@/lib/semantic-draft/checks/gate-types";
import type { StagingStatus } from "../checks/use-auto-staging";
import { StagingStatusLabel } from "../checks/staging-status";
import { ReviewPublishButton } from "../review/review-publish-button";

/** Where the dataset's changes are: saving, pending, conflicting or failed. */
function saveLabels({ saving, stale, saveError, rowEditing, dirty }: SaveState) {
  if (saving) return ["Saving…", "Saving…"];
  if (stale) return ["Changes need reloading", "Conflict"];
  if (saveError) return ["Couldn’t save", "Not saved"];
  if (rowEditing && dirty) return ["Finish editing", "Unsaved"];
  if (dirty) return ["Changes pending", "Unsaved"];
  // A saved draft needs no label; only work in progress or trouble does.
  return [null, null];
}

type SaveState = {
  saving: boolean;
  stale: boolean;
  saveError?: string;
  rowEditing: boolean;
  dirty: boolean;
};

/** The draft editor's header: save state, staging, discard or retry, and review. */
export function DraftEditorHeader({
  save,
  staging,
  busy,
  canRetry,
  onDiscard,
  onRetry,
  reviewHref,
  reviewBlocked,
  failingChecks,
  contract,
  viewActions,
}: {
  save: SaveState;
  staging?: StagingStatus;
  /** Another editor or check holds the draft. */
  busy: boolean;
  canRetry: boolean;
  onDiscard: () => void;
  onRetry: () => void;
  /** Set when there is something to review and nothing is in progress. */
  reviewHref?: string | undefined;
  /** The checks failing on the draft, opened from the staging status. */
  failingChecks?: readonly GateResult[];
  contract?: unknown;
  /** Why there is nothing to review, shown as the disabled button's tooltip. */
  reviewBlocked?: string | undefined;
  viewActions?: ReactNode;
}) {
  const { saving, stale, saveError, rowEditing, dirty } = save;
  const [label, short] = saveLabels(save);
  return (
    <WorkspaceHeaderContent
      context={null}
      actions={
        <div className="flex items-center gap-2">
          <p role="status" className="text-base text-text-dim" aria-live="polite">
            <span className="hidden sm:inline">{label}</span>
            <span className="sm:hidden">{short}</span>
          </p>
          {staging && !saving && !dirty && !saveError && !stale ? (
            <StagingStatusLabel status={staging} failing={failingChecks} contract={contract} />
          ) : null}
          {/* Only when there is something to discard, so the header doesn't shift. */}
          {(dirty || stale || rowEditing) && (!saveError || stale) ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy || saving}
              onClick={onDiscard}
            >
              {stale ? "Reload table" : "Discard"}
            </Button>
          ) : null}
          {saveError && !stale ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canRetry}
              onClick={onRetry}
            >
              <span className="sm:hidden">Retry</span>
              <span className="hidden sm:inline">Retry save</span>
            </Button>
          ) : null}
          {/* Review & publish is the only review path; disabled, it holds its place while editing. */}
          <ReviewPublishButton
            href={reviewHref}
            reason={reviewBlocked}
            className={!reviewHref && (dirty || rowEditing || busy) ? "hidden sm:inline-flex" : ""}
          />
          {viewActions}
        </div>
      }
    />
  );
}
