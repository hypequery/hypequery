"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { DataTable } from "@/components/ui/data-table";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { LocalDateTime } from "@/components/ui/local-date-time";
import { cursorPageSearch, hasPreviousCursorPage } from "@/lib/client/cursor-pages";

/** One audit event as the log shows it, labelled on the server. */
export type AuditLogRow = {
  readonly id: string;
  readonly createdAt: string;
  readonly actor: string;
  readonly action: string;
  readonly summary: string;
};

const columns: ColumnDef<AuditLogRow>[] = [
  {
    id: "when",
    header: "When",
    cell: ({ row }) => (
      <>
        <span className="whitespace-nowrap">
          <LocalDateTime value={row.original.createdAt} />
        </span>
        {/* Phone width drops Who and What; keep them with the time. */}
        <span className="mt-1 block sm:hidden">{row.original.actor}</span>
        <span className="block font-medium sm:hidden">{row.original.action}</span>
      </>
    ),
    meta: { className: "align-top sm:align-middle" },
  },
  {
    id: "who",
    header: "Who",
    cell: ({ row }) => row.original.actor,
    meta: { className: "hidden sm:table-cell" },
  },
  {
    id: "what",
    header: "What",
    cell: ({ row }) => row.original.action,
    meta: { className: "hidden whitespace-nowrap sm:table-cell" },
  },
  {
    id: "details",
    header: "Details",
    cell: ({ row }) => row.original.summary,
    meta: { className: "align-top wrap-anywhere sm:align-middle" },
  },
];

/** The audit log, newest first, a server page at a time. */
export function AuditLogTable({
  rows,
  nextCursor,
}: {
  rows: readonly AuditLogRow[];
  nextCursor: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const later = hasPreviousCursorPage(searchParams);
  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(row) => row.id}
      ariaLabel="Audit events"
      emptyMessage={later ? "No older events." : "Nothing has been recorded yet."}
      pagination={{
        label: later ? "Older events" : "Newest events",
        hasPrevious: later,
        hasNext: Boolean(nextCursor),
        onPageChange: (direction) =>
          router.push(
            `${pathname}?${cursorPageSearch(searchParams, direction, nextCursor).toString()}`,
          ),
      }}
    />
  );
}
