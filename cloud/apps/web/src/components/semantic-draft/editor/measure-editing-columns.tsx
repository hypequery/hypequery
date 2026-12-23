"use client";
import type { DataTableColumnDef } from "@/components/ui/data-table-features";
import { MeasureDefinition } from "@/components/datasets/measure-definition";
import type { MeasureEditDisplay } from "@/components/semantic-draft/editor/measure-display";
import { RowOptions, UnsavedDot } from "./editing-table-parts";
import type { MeasureEdit } from "@/lib/semantic-draft/contract/measure-input";

export type MeasureEditingRow = {
  edit: MeasureEdit;
  /** Type and definition as people read them, with the fixed filters. */
  display: MeasureEditDisplay;
  index: number;
  changed: boolean;
  exiting: boolean;
  disabled: boolean;
  checking: boolean;
  editRow: () => void;
  remove: () => void;
};

/** The draft editor's measures table columns; the row editor spans them all. */
export const measureEditingColumns: DataTableColumnDef<MeasureEditingRow>[] = [
  {
    id: "status",
    enableSorting: false,
    header: "",
    cell: ({ row }) => <UnsavedDot changed={row.original.changed} />,
  },
  {
    id: "name",
    accessorFn: (row) => row.edit.name,
    sortFn: "alphanumeric",
    header: "Name",
    cell: ({ row }) => <span className="font-mono">{row.original.edit.name}</span>,
  },
  {
    id: "label",
    accessorFn: (row) => row.edit.label,
    sortFn: "alphanumeric",
    header: "Label",
    cell: ({ row }) => row.original.edit.label || "—",
  },
  {
    id: "type",
    accessorFn: (row) => row.display.type,
    sortFn: "alphanumeric",
    header: "Type",
    cell: ({ row }) => (
      <span className="whitespace-nowrap rounded border border-border bg-bg-alt px-1.5 py-0.5 text-xs">
        {row.original.display.type}
      </span>
    ),
  },
  {
    id: "definition",
    accessorFn: (row) => row.display.definition,
    sortFn: "alphanumeric",
    header: "Definition",
    cell: ({ row }) => (
      <div className="min-w-40 max-w-[50ch] space-y-0.5">
        <MeasureDefinition row={row.original.display} />
      </div>
    ),
  },
  {
    id: "format",
    accessorFn: (row) => [row.edit.format, row.edit.currency].filter(Boolean).join(" · "),
    sortFn: "alphanumeric",
    header: "Format",
    cell: ({ row }) =>
      [row.original.edit.format, row.original.edit.currency].filter(Boolean).join(" · ") || "—",
  },
  {
    id: "actions",
    enableSorting: false,
    header: "",
    cell: ({ row: { original: row } }) => (
      <RowOptions
        name={row.edit.name}
        editDisabled={row.disabled}
        deleteDisabled={row.disabled || row.checking}
        onEdit={row.editRow}
        onDelete={row.remove}
      />
    ),
  },
];
