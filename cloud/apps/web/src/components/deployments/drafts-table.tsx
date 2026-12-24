"use client";
import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorNotice } from "@/components/ui/error-notice";
import { DataTable } from "@/components/ui/data-table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { reopenDraft } from "@/lib/deployments/client/draft-archive";
import type { DraftSummary } from "@/lib/deployments/drafts";
import { ArchivedDraftDialog } from "./archived-draft-dialog";
import { draftColumns } from "./draft-columns";
import { DeleteDialog, RenameDialog } from "./draft-management-dialogs";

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
  const columns = useMemo(
    () =>
      draftColumns({
        canManage,
        userId,
        canDeleteAny,
        reopeningId,
        onReopen: (draft) => void reopen(draft),
        onInspect: (draft) => {
          clearError();
          setInspecting(draft);
        },
        onRename: setRenaming,
        onDelete: setDeleting,
      }),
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
