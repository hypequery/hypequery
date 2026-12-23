"use client";

import type { ReactNode } from "react";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { RiDeleteBinLine as Trash2 } from "@remixicon/react";

import { SectionHeading } from "@/components/ui/page-section";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { DataTable } from "@/components/ui/data-table";
import { isCredentialActive } from "@/components/credentials/credential-status";

export type CredentialListItem = {
  id: string;
  label: string;
  tokenPrefix: string;
  expiresAt: string | null;
  revokedAt: string | null;
};

function dateLabel(value: string) {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(value));
}

export function CredentialSectionHeading({
  id,
  title,
  description,
  activeCount,
}: {
  id: string;
  title: string;
  description: string;
  activeCount: number;
}) {
  return (
    <div className="border-b border-border pb-3">
      <SectionHeading
        id={id}
        title={title}
        description={description}
        actions={<span className="shrink-0 text-base text-text-dim">{activeCount} active</span>}
      />
    </div>
  );
}

export function CredentialList<TCredential extends CredentialListItem>({
  credentials,
  loading,
  loadingLabel,
  emptyLabel,
  isRevoking,
  onRevoke,
  renderDetails,
}: {
  credentials: readonly TCredential[];
  loading: boolean;
  loadingLabel: string;
  emptyLabel: string;
  isRevoking: (id: string) => boolean;
  onRevoke: (credentialId: string) => void;
  renderDetails?: (credential: TCredential) => ReactNode;
}) {
  const columns: ColumnDef<TCredential>[] = [
    {
      accessorKey: "label",
      header: "Name",
      cell: ({ row }) => (
        <div className="min-w-36">
          <p className="font-medium text-foreground">{row.original.label}</p>
          <p className="mt-1 font-mono text-text-dim">{row.original.tokenPrefix}</p>
        </div>
      ),
    },
    {
      id: "permissions",
      header: "Access",
      cell: ({ row }) => (
        <div className="min-w-32 text-muted-foreground">{renderDetails?.(row.original) ?? "—"}</div>
      ),
    },
    {
      id: "expires",
      header: "Expires",
      cell: ({ row }) => (
        <span className="whitespace-nowrap">
          {row.original.expiresAt ? dateLabel(row.original.expiresAt) : "Until revoked"}
        </span>
      ),
    },
    {
      id: "status",
      header: "Status",
      cell: ({ row }) => {
        const credential = row.original;
        const active = isCredentialActive(credential);
        return (
          <span
            className={`rounded-md bg-border/30 px-2 py-1 font-medium ${active ? "text-success" : "text-text-dim"}`}
          >
            {active ? "Active" : credential.revokedAt ? "Revoked" : "Expired"}
          </span>
        );
      },
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      cell: ({ row }) => {
        const credential = row.original;
        const active = isCredentialActive(credential);
        return (
          <div className="flex justify-end">
            <MoreActionsMenu
              label={`Options for ${credential.label}`}
              tooltip="Options"
              width="w-40"
            >
              <ActionMenuItem
                aria-label={`Revoke ${credential.label}`}
                destructive
                disabled={!active || isRevoking(credential.id)}
                onSelect={() => onRevoke(credential.id)}
              >
                <Trash2 aria-hidden />
                {active ? "Revoke" : "Revoked"}
              </ActionMenuItem>
            </MoreActionsMenu>
          </div>
        );
      },
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={credentials}
      loading={loading}
      ariaLabel={loading ? loadingLabel : undefined}
      emptyMessage={emptyLabel}
    />
  );
}
