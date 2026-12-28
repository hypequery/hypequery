"use client";

import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import type { DraftSummary } from "@/lib/deployments/drafts";
import { releaseDateFormatter } from "@/lib/deployments/release-summary";
import { DraftActions, type DraftActionsProps } from "./draft-actions";

const SOURCE_LABELS = { chat: "Chat", code: "CLI" } as const;

function activityLabel(draft: DraftSummary) {
  return releaseDateFormatter.format(new Date(draft.archivedAt ?? draft.updatedAt));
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

/** The drafts table's columns; `actions` is what each row may do. */
export function draftColumns(actions: DraftActionsProps): ColumnDef<DraftSummary>[] {
  return [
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
      cell: ({ row }) => <DraftActions draft={row.original} {...actions} />,
    },
  ];
}
