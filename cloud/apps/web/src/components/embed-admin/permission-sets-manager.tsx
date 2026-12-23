"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RiArrowLeftLine as Back } from "@remixicon/react";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable } from "@/components/ui/data-table";
import { Skeleton } from "@/components/ui/skeleton";
import { embedAdminRequest } from "@/lib/embed-admin/api";
import type { CatalogDataset } from "@/lib/embed-admin/field-catalog";
import {
  permissionSetSummary,
  type StoredPermissionSet,
} from "@/lib/embed-admin/permission-set-form";
import { AdminError } from "./admin-error";
import { PermissionSetEditor } from "./permission-set-editor";

const number = new Intl.NumberFormat("en-GB");

export function PermissionSetsManager({
  catalog,
  canManage,
}: {
  catalog: readonly CatalogDataset[];
  canManage: boolean;
}) {
  const [sets, setSets] = useState<StoredPermissionSet[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The open editor is in the URL (`?set=<id>` or `?set=new`), so Back returns to the list.
  const router = useRouter();
  const pathname = usePathname();
  const openSet = useSearchParams().get("set");
  // Whether this page pushed the editor's URL, so closing it can go back rather than forward.
  const pushed = useRef(false);
  const setEditing = (next: StoredPermissionSet | "new" | null) => {
    if (next) {
      pushed.current = true;
      router.push(`${pathname}?set=${encodeURIComponent(next === "new" ? "new" : next.id)}`);
    } else if (pushed.current) {
      pushed.current = false;
      router.back();
    } else router.replace(pathname);
  };
  const [deleting, setDeleting] = useState<StoredPermissionSet | null>(null);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void embedAdminRequest<{ permissionSets: StoredPermissionSet[] }>(
      "/api/embed/permission-sets",
    ).then((result) => {
      if (!active) return;
      if (result.ok) setSets(result.data.permissionSets);
      else {
        setError(result.error);
        setSets([]);
      }
    });
    return () => {
      active = false;
    };
  }, [reload]);

  async function remove(set: StoredPermissionSet) {
    setBusy(true);
    setDeleteError(null);
    const result = await embedAdminRequest(
      `/api/embed/permission-sets/${encodeURIComponent(set.id)}`,
      { method: "DELETE" },
    );
    setBusy(false);
    if (!result.ok) return setDeleteError(result.error);
    setDeleting(null);
    setSets((current) => (current ?? []).filter((item) => item.id !== set.id));
  }

  const editing: StoredPermissionSet | "new" | null =
    openSet === "new" ? "new" : (sets?.find((set) => set.id === openSet) ?? null);
  // A link to a set that no longer exists opens the list.
  const missing = openSet !== null && openSet !== "new" && sets !== null && editing === null;
  useEffect(() => {
    if (missing) router.replace(pathname);
  }, [missing, router, pathname]);

  if (openSet !== null && openSet !== "new" && sets === null) {
    return (
      <div role="status" aria-label="Loading permission set" aria-busy="true" className="space-y-3">
        <Skeleton aria-hidden="true" className="h-6 w-48" />
        <Skeleton aria-hidden="true" className="h-4 w-72" />
      </div>
    );
  }

  if (editing) {
    return (
      <div className="space-y-4">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 h-7 gap-1 px-2 font-normal text-muted-foreground"
          onClick={() => {
            setEditing(null);
            setReload((count) => count + 1);
          }}
        >
          <Back aria-hidden />
          Permission sets
        </Button>
        <PermissionSetEditor
          key={editing === "new" ? "new" : `${editing.id}:${editing.revision}`}
          stored={editing === "new" ? null : editing}
          catalog={catalog}
          canManage={canManage}
          onCancel={() => {
            setEditing(null);
            // A stale edit comes back to fresh data.
            setReload((count) => count + 1);
          }}
          onSaved={(saved) => {
            setSets((current) =>
              [...(current ?? []).filter((item) => item.id !== saved.id), saved].sort((a, b) =>
                a.name.localeCompare(b.name),
              ),
            );
            setEditing(null);
          }}
        />
      </div>
    );
  }

  const columns: ColumnDef<StoredPermissionSet>[] = [
    {
      accessorKey: "label",
      header: "Permission set",
      cell: ({ row }) => (
        <div className="min-w-40">
          <p className="font-medium text-foreground">{row.original.label}</p>
          <p className="mt-1 font-mono text-text-dim">{row.original.name}</p>
        </div>
      ),
    },
    {
      id: "data",
      header: "Data",
      cell: ({ row }) => {
        const summary = permissionSetSummary(row.original.datasets, catalog);
        return (
          <div className="min-w-36 text-muted-foreground">
            {summary.all
              ? "Every dataset, including new ones"
              : `${summary.datasets} ${summary.datasets === 1 ? "dataset" : "datasets"}`}
            {summary.narrowed ? " · some fields hidden" : ""}
            {summary.unpublished.length > 0 ? (
              <span className="block text-amber-700 dark:text-amber-400">
                {summary.unpublished.length} no longer published
              </span>
            ) : null}
          </div>
        );
      },
    },
    {
      id: "limits",
      header: "Messages per day",
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-muted-foreground">
          {number.format(row.original.limits.messagesPerUserPerDay)} per user ·{" "}
          {number.format(row.original.limits.messagesPerTenantPerDay)} per customer
        </span>
      ),
    },
    {
      id: "model",
      header: "Model",
      cell: ({ row }) => (row.original.modelTier === "premium" ? "Premium" : "Standard"),
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      cell: ({ row }) => (
        <div className="flex justify-end">
          <MoreActionsMenu
            label={`Options for ${row.original.label}`}
            tooltip="Options"
            width="w-36"
          >
            <ActionMenuItem onSelect={() => setEditing(row.original)}>
              {canManage ? "Edit" : "View"}
            </ActionMenuItem>
            {canManage ? (
              <ActionMenuItem
                destructive
                onSelect={() => {
                  setDeleteError(null);
                  setDeleting(row.original);
                }}
              >
                Delete
              </ActionMenuItem>
            ) : null}
          </MoreActionsMenu>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      {canManage ? (
        <div className="flex justify-end">
          <Button size="sm" onClick={() => setEditing("new")}>
            New permission set
          </Button>
        </div>
      ) : null}
      <AdminError message={error} />
      {sets === null ? (
        <div role="status" aria-label="Loading permission sets" className="space-y-2">
          {[0, 1, 2].map((row) => (
            <Skeleton key={row} className="h-10 w-full" />
          ))}
        </div>
      ) : (
        <DataTable
          columns={columns}
          data={sets}
          emptyMessage="No permission sets yet. Create one to choose what end users can see."
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={deleting ? `Delete ${deleting.label}?` : ""}
        description={
          <>
            Tokens that name <span className="font-mono">{deleting?.name}</span> stop working on
            their next request. This can&apos;t be undone.
          </>
        }
        error={deleteError}
        confirmLabel="Delete permission set"
        pendingLabel="Deleting…"
        destructive
        pending={busy}
        onConfirm={() => deleting && void remove(deleting)}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
