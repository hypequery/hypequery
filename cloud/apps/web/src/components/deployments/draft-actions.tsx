"use client";

import Link from "next/link";
import { toast } from "sonner";
import { draftReviewHref } from "@/components/app/workspace-selection";
import { ActionMenuItem as MenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { absoluteUrl } from "@/lib/client/browser-url";
import { draftManagementRefusal, isDraftReviewable } from "@/lib/deployments/draft-status";
import type { DraftSummary } from "@/lib/deployments/drafts";

/** Clipboard writes can be refused in some browsers and app views; the action stays harmless. */
async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success("Staging URL copied");
  } catch {
    toast.error("Couldn’t copy the staging URL");
  }
}

export type DraftActionsProps = {
  readonly canManage: boolean;
  readonly userId?: string;
  /** Admins delete anyone's draft; others only their own. */
  readonly canDeleteAny: boolean;
  /** The draft being reopened: every other Reopen waits for it. */
  readonly reopeningId: string | null;
  readonly onReopen: (draft: DraftSummary) => void;
  readonly onInspect: (draft: DraftSummary) => void;
  readonly onRename: (draft: DraftSummary) => void;
  readonly onDelete: (draft: DraftSummary) => void;
};

/** A draft's row actions: the likeliest next step as a button, the rest in its menu. */
export function DraftActions({
  draft,
  canManage,
  userId,
  canDeleteAny,
  reopeningId,
  onReopen,
  onInspect,
  onRename,
  onDelete,
}: DraftActionsProps & { readonly draft: DraftSummary }) {
  const modelHref = `/datasets?draft=${encodeURIComponent(draft.id)}`;
  // The server applies the same rules (draftManagementRefusal).
  const facts = {
    source: draft.source,
    archived: draft.state === "archived",
    currentRevision: draft.currentRevision,
    releaseIsLive: draft.releaseIsLive,
  };
  const canDelete =
    canManage &&
    !draftManagementRefusal("delete", facts) &&
    (canDeleteAny || draft.createdByUserId === userId);
  const canRename = canManage && !draftManagementRefusal("rename", facts);
  // A live draft has nothing left to publish; it leads with Open.
  const reviewable = canManage && isDraftReviewable(draft.state);
  if (draft.archivedAt)
    return (
      <div className="flex items-center justify-end gap-1">
        {canManage ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={reopeningId !== null}
            loading={reopeningId === draft.id}
            loadingText="Reopening…"
            onClick={() => onReopen(draft)}
          >
            Reopen
          </Button>
        ) : null}
        <MoreActionsMenu label={`More actions for ${draft.name}`} triggerClassName="size-8">
          <MenuItem onSelect={() => onInspect(draft)}>View archive</MenuItem>
          {canDelete ? (
            <MenuItem destructive onSelect={() => onDelete(draft)}>
              Delete
            </MenuItem>
          ) : null}
        </MoreActionsMenu>
      </div>
    );
  return (
    <div className="flex items-center justify-end gap-1">
      {reviewable ? (
        <Button asChild size="sm" variant="outline">
          <Link
            href={draftReviewHref(draft.id)}
            aria-label={draft.stale ? "Update & review" : "Review & publish"}
          >
            <span className="sm:hidden">Review</span>
            <span className="hidden sm:inline">
              {draft.stale ? "Update & review" : "Review & publish"}
            </span>
          </Link>
        </Button>
      ) : (
        <Button asChild size="sm" variant="outline">
          <Link href={modelHref}>Open</Link>
        </Button>
      )}
      {reviewable || draft.state !== "unsaved" || canRename || canDelete ? (
        <MoreActionsMenu label={`More actions for ${draft.name}`} triggerClassName="size-8">
          {reviewable ? <MenuItem href={modelHref}>Open</MenuItem> : null}
          {draft.state !== "unsaved" ? (
            <MenuItem
              onSelect={() => void copyText(absoluteUrl(draft.stagingUrl))}
              aria-label={`Copy staging URL for ${draft.name}`}
            >
              Copy staging URL
            </MenuItem>
          ) : null}
          {canRename ? <MenuItem onSelect={() => onRename(draft)}>Rename</MenuItem> : null}
          {canDelete ? (
            <MenuItem destructive onSelect={() => onDelete(draft)}>
              Delete
            </MenuItem>
          ) : null}
        </MoreActionsMenu>
      ) : null}
    </div>
  );
}
