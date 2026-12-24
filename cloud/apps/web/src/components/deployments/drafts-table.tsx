"use client";
import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { toast } from "sonner";
import { ActionMenuItem as MenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { DataTable } from "@/components/ui/data-table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { DraftSummary } from "@/lib/deployments/drafts";
import { draftManagementRefusal, isDraftReviewable } from "@/lib/deployments/draft-status";
import { absoluteUrl } from "@/lib/client/browser-url";
import { RenameDialog, DeleteDialog } from "./draft-management-dialogs";
import { ArchivedDraftDialog } from "./archived-draft-dialog";
import { reopenDraft } from "../../lib/deployments/client/draft-archive";
import { releaseDateFormatter } from "@/lib/deployments/release-summary";
import { useAsyncAction } from "@/lib/client/use-async-action";

const SOURCE_LABELS = { chat: "Chat", code: "CLI" } as const;

function activityLabel(draft: DraftSummary) {
  return releaseDateFormatter.format(new Date(draft.archivedAt ?? draft.updatedAt));
}

/** Clipboard writes can be refused in some browsers and app views; the action stays harmless. */
async function copyText(value: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success("Staging URL copied");
  } catch {
    toast.error("Couldn’t copy the staging URL");
  }
}

const STATUS_LABELS: Record<DraftSummary["state"], readonly [string, string]> = {
  archived: ["Archived", "bg-bg-alt text-text-dim"],
  live: ["Live", "bg-success/10 text-success"],
  behind: ["Behind Published", "bg-amber-500/10 text-amber-700 dark:text-amber-300"],
  unsaved: ["Unsaved", "bg-bg-alt text-text-dim"],
  changes: ["Unpublished changes", "bg-accent-soft text-accent"],
  ready: ["Ready to review", "bg-accent-soft text-accent"],
};

function DraftStatus({ draft }: { draft: DraftSummary }) {
  const [label, tone] = STATUS_LABELS[draft.state];
  return (
    <span
      className={`inline-flex h-6 items-center whitespace-nowrap rounded-full px-2.5 text-base font-medium ${tone}`}
    >
      {label}
    </span>
  );
}

export function DraftsTable({
  drafts,
  archivedDrafts = [],
  canManage,
  userId,
  canDeleteAny = false,
}: {
  drafts: readonly DraftSummary[];
  archivedDrafts?: readonly DraftSummary[];
  canManage: boolean;
  userId?: string;
  canDeleteAny?: boolean;
}) {
  const router = useRouter();
  const [renaming, setRenaming] = useState<DraftSummary | null>(null);
  const [deleting, setDeleting] = useState<DraftSummary | null>(null);
  const [inspecting, setInspecting] = useState<DraftSummary | null>(null);
  // Keyed by draft: the row that is reopening shows it; every Reopen waits for it.
  const reopening = useAsyncAction({ fallback: "Could not reopen the draft." });
  const { error, run: runReopen, reset: clearError } = reopening;
  const reopeningId = reopening.runningKeys[0] ?? null;
  const reopen = useCallback(
    (draft: DraftSummary) =>
      runReopen(
        async () => {
          const href = await reopenDraft(draft.id);
          router.push(href);
          router.refresh();
        },
        { key: draft.id },
      ),
    [runReopen, router],
  );
  const columns = useMemo<ColumnDef<DraftSummary>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Draft",
        cell: ({ row }) => {
          const draft = row.original;
          return (
            <div className="min-w-0 space-y-1">
              <p className="break-words text-base font-medium text-foreground">{draft.name}</p>
              <p className="flex flex-wrap gap-x-3 gap-y-1 text-base text-text-dim">
                <span>{SOURCE_LABELS[draft.source]}</span>
                {/* Phone width drops the activity and status columns; keep both with the draft. */}
                <span className="basis-full sm:hidden">{activityLabel(draft)}</span>
              </p>
              <div className="sm:hidden">
                <DraftStatus draft={draft} />
              </div>
            </div>
          );
        },
      },
      {
        accessorKey: "updatedAt",
        header: "Last activity",
        meta: { className: "hidden sm:table-cell" },
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-base text-muted-foreground">
            {activityLabel(row.original)}
          </span>
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        meta: { className: "hidden sm:table-cell" },
        cell: ({ row }) => <DraftStatus draft={row.original} />,
      },
      {
        id: "actions",
        header: () => <span className="block text-right">Actions</span>,
        cell: ({ row }) => {
          const draft = row.original;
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
                    onClick={() => void reopen(draft)}
                  >
                    Reopen
                  </Button>
                ) : null}
                <MoreActionsMenu label={`More actions for ${draft.name}`} triggerClassName="size-8">
                  <MenuItem
                    onSelect={() => {
                      clearError();
                      setInspecting(draft);
                    }}
                  >
                    View archive
                  </MenuItem>
                  {canDelete ? (
                    <MenuItem destructive onSelect={() => setDeleting(draft)}>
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
                    href={`/datasets/review?draft=${encodeURIComponent(draft.id)}`}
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
                  <Link href={`/datasets?draft=${encodeURIComponent(draft.id)}`}>Open</Link>
                </Button>
              )}
              {reviewable || draft.state !== "unsaved" || canRename || canDelete ? (
                <MoreActionsMenu label={`More actions for ${draft.name}`} triggerClassName="size-8">
                  {reviewable ? (
                    <MenuItem href={`/datasets?draft=${encodeURIComponent(draft.id)}`}>
                      Open
                    </MenuItem>
                  ) : null}
                  {draft.state !== "unsaved" ? (
                    <MenuItem
                      onSelect={() => void copyText(absoluteUrl(draft.stagingUrl))}
                      aria-label={`Copy staging URL for ${draft.name}`}
                    >
                      Copy staging URL
                    </MenuItem>
                  ) : null}
                  {canRename ? (
                    <MenuItem onSelect={() => setRenaming(draft)}>Rename</MenuItem>
                  ) : null}
                  {canDelete ? (
                    <MenuItem destructive onSelect={() => setDeleting(draft)}>
                      Delete
                    </MenuItem>
                  ) : null}
                </MoreActionsMenu>
              ) : null}
            </div>
          );
        },
      },
    ],
    [canManage, canDeleteAny, userId, reopeningId, reopen, clearError],
  );
  return (
    <section aria-label="Project drafts" className="w-full">
      <Tabs defaultValue="open">
        <TabsList aria-label="Draft status">
          <TabsTrigger value="open">Open drafts ({drafts.length})</TabsTrigger>
          <TabsTrigger value="archived">Archived drafts ({archivedDrafts.length})</TabsTrigger>
        </TabsList>
        {error ? <ErrorNotice message={error} className="py-3" /> : null}
        <TabsContent value="open" className="pt-3">
          <DataTable
            columns={columns}
            data={[...drafts]}
            pageSize={10}
            emptyMessage="No open drafts. Create one from Published or deploy with a draft name."
          />
        </TabsContent>
        <TabsContent value="archived" className="pt-3">
          <p className="mb-3 text-base text-text-dim">
            Completed drafts are kept here after publication. Reopen restores the saved model and
            base; Published stays live.
          </p>
          <DataTable
            columns={columns}
            data={[...archivedDrafts]}
            pageSize={10}
            emptyMessage="No archived drafts yet. Completed drafts appear here after publishing."
          />
        </TabsContent>
      </Tabs>
      <ArchivedDraftDialog
        draft={inspecting}
        canManage={canManage}
        onClose={() => setInspecting(null)}
      />
      <RenameDialog
        draft={renaming}
        onClose={() => setRenaming(null)}
        onDone={() => {
          setRenaming(null);
          router.refresh();
        }}
      />
      <DeleteDialog
        draft={deleting}
        onClose={() => setDeleting(null)}
        onDone={() => {
          setDeleting(null);
          router.refresh();
        }}
      />
    </section>
  );
}
