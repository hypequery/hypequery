"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  RiArrowGoBackLine as UndoIcon,
  RiFileEditLine as OpenDraft,
  RiUploadCloud2Line as Publish,
} from "@remixicon/react";
import { draftReviewHref } from "@/components/app/workspace-selection";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { draftHrefFor } from "./correction-draft";
import { FixDiff, FixPreview } from "./fix-preview";
import { useOpenDraft, useUndoFix, type StagedCorrection } from "./use-save-fix";

/**
 * Where a correction went: the change, the number before and after on
 * Production, and the way into the draft: to the change itself, to edit it
 * there, or to review and publish the draft. Undo while nothing came after it.
 */
export function DraftStatus({
  answerId,
  partId,
  partKind,
  staged,
  status,
  onReanswer,
  onUndone,
}: {
  answerId: string;
  partId?: string | undefined;
  /** The corrected part's kind, so Open draft lands on its dataset page. */
  partKind?: string | undefined;
  staged: StagedCorrection;
  /** The correction's line, e.g. "Correction #3 · in draft fix-revenue". */
  status?: string | undefined;
  onReanswer?: (() => void) | undefined;
  onUndone?: (() => void) | undefined;
}) {
  const router = useRouter();
  const openDraft = useOpenDraft();
  const { undo, running: undoing } = useUndoFix({ answerId, onUndone: () => onUndone?.() });
  const { revision } = staged;
  return (
    <section
      aria-label="Correction"
      data-slot="draft-status"
      className="flex flex-col gap-2 rounded-lg border border-accent/40 bg-card p-3 text-base"
    >
      <p className="text-xs text-muted-foreground">
        {status ?? `Correction · in draft${staged.draftName ? ` “${staged.draftName}”` : ""}`}
      </p>
      <FixDiff fix={staged.fix} />
      <FixPreview answerId={answerId} partId={partId} fix={staged.fix} />
      {/* One next step; the rest in a menu. */}
      <div className="flex items-center justify-end gap-1">
        {onReanswer ? (
          <Button type="button" size="sm" onClick={onReanswer}>
            Re-answer with this
          </Button>
        ) : (
          <Button asChild size="sm">
            <Link href={draftReviewHref(staged.draftId)}>Review and publish</Link>
          </Button>
        )}
        <MoreActionsMenu label="More for this correction" width="w-52">
          <ActionMenuItem
            onSelect={() =>
              openDraft(staged.draftId, draftHrefFor(staged.draftId, staged.fix, partKind))
            }
          >
            <OpenDraft aria-hidden />
            Open draft
          </ActionMenuItem>
          {onReanswer ? (
            <ActionMenuItem onSelect={() => router.push(draftReviewHref(staged.draftId))}>
              <Publish aria-hidden />
              Review and publish
            </ActionMenuItem>
          ) : null}
          {revision !== undefined && onUndone ? (
            <ActionMenuItem
              disabled={undoing}
              onSelect={() => void undo({ draftId: staged.draftId, revision })}
            >
              <UndoIcon aria-hidden />
              {undoing ? "Undoing…" : "Undo"}
            </ActionMenuItem>
          ) : null}
        </MoreActionsMenu>
      </div>
    </section>
  );
}
