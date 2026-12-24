"use client";

import Link from "next/link";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { LocalDateTime } from "@/components/ui/local-date-time";

/** One customer's users and datasets, labelled and linked on the server. */
export type TenantEndUserRow = {
  readonly id: string;
  readonly name: string;
  /** The Logs URL showing this user's requests. */
  readonly href: string;
  readonly calls: number;
  readonly errors: number;
  readonly lastSeenAt: string;
};

export type TenantDatasetRow = {
  readonly name: string;
  readonly label: string;
  readonly queries: number;
  readonly calls: number;
  readonly errors: number;
};

export type TenantErrorRow = { readonly id: string; readonly code: string; readonly count: number };

const NUMBER = { className: "text-right tabular-nums" };

const endUserColumns: ColumnDef<TenantEndUserRow>[] = [
  {
    id: "user",
    header: "User",
    cell: ({ row }) => (
      <Link
        href={row.original.href}
        className="text-foreground hover:underline"
        title={row.original.id}
      >
        {row.original.name}
      </Link>
    ),
    meta: { className: "max-w-48 truncate" },
  },
  { id: "calls", header: "Calls", cell: ({ row }) => row.original.calls, meta: NUMBER },
  { id: "errors", header: "Errors", cell: ({ row }) => row.original.errors, meta: NUMBER },
  {
    id: "lastSeen",
    header: "Last seen",
    cell: ({ row }) => <LocalDateTime value={row.original.lastSeenAt} />,
    meta: { className: "whitespace-nowrap text-muted-foreground" },
  },
];

const datasetColumns: ColumnDef<TenantDatasetRow>[] = [
  {
    id: "dataset",
    header: "Dataset",
    cell: ({ row }) => <span title={row.original.name}>{row.original.label}</span>,
    meta: { className: "max-w-48 truncate" },
  },
  { id: "queries", header: "Queries", cell: ({ row }) => row.original.queries, meta: NUMBER },
  { id: "calls", header: "Calls", cell: ({ row }) => row.original.calls, meta: NUMBER },
  { id: "errors", header: "Errors", cell: ({ row }) => row.original.errors, meta: NUMBER },
];

export function TenantEndUsersTable({ rows }: { rows: readonly TenantEndUserRow[] }) {
  return (
    <DataTable
      columns={endUserColumns}
      data={rows}
      pageSize="all"
      getRowId={(row) => row.id}
      ariaLabel="Users"
      emptyMessage="No calls made for this customer's users."
    />
  );
}

export function TenantDatasetsTable({ rows }: { rows: readonly TenantDatasetRow[] }) {
  return (
    <DataTable
      columns={datasetColumns}
      data={rows}
      pageSize="all"
      getRowId={(row) => row.name}
      ariaLabel="Datasets"
      emptyMessage="No datasets used."
    />
  );
}

const errorColumns: ColumnDef<TenantErrorRow>[] = [
  {
    id: "code",
    header: "Error",
    cell: ({ row }) => <span className="font-mono">{row.original.code}</span>,
    meta: { className: "max-w-48 truncate" },
  },
  { id: "count", header: "Requests", cell: ({ row }) => row.original.count, meta: NUMBER },
];

export function TenantErrorsTable({ rows }: { rows: readonly TenantErrorRow[] }) {
  return (
    <DataTable
      columns={errorColumns}
      data={rows}
      pageSize="all"
      getRowId={(row) => row.id}
      ariaLabel="Errors"
      emptyMessage="No errors."
    />
  );
}
