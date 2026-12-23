"use client";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { useState, useMemo, type ReactNode } from "react";
import { useTable } from "@tanstack/react-table";
import { useDatasetHeading } from "@/components/datasets/dataset-heading";
import { RiDeleteBinLine, RiEditLine, RiAddLine } from "@remixicon/react";
import { dataTableFeatures, type DataTableColumnDef } from "@/components/ui/data-table-features";
import { useStableSort, type SortState } from "@/components/ui/use-stable-sort";
import { DataTableView } from "@/components/ui/data-table";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import type { RowChanges } from "@/lib/semantic-draft/review/row-changes";
import { RemovedRows, rowChangeClass } from "./row-changes";
export type DraftFieldEdit = { originalName?: string; name: string; label: string };
export type DraftFieldRowEditor<T> = { index: number; value: T };
export type DraftFieldTableProps<T extends DraftFieldEdit> = {
  edits: readonly T[];
  baseline: readonly T[];
  editor: DraftFieldRowEditor<T> | null;
  disabled: boolean;
  checking: boolean;
  readOnlyNames?: readonly string[];
  suggestions?: ReactNode;
  /** After the Add button, e.g. the dataset's ⋯ menu. */
  toolbarEnd?: ReactNode;
  /** With "Show changes" on: each row against Production, and what was removed. */
  changes?: RowChanges;
  /** Beside the Add button, e.g. the "Show changes" toggle. */
  toolbarStart?: ReactNode;
  onEdit: (index: number) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
};
type Row<T> = {
  edit: T;
  index: number;
  changed: boolean;
  readOnly: boolean;
  disabled: boolean;
  checking: boolean;
  editRow: () => void;
  remove: () => void;
  context: unknown;
};
export type DraftFieldColumn<T, C = undefined> = {
  key: string;
  label: string;
  /**
   * `locked` while another row is open, a save is checking, or the table is
   * disabled; `context` is the table's `renderContext`, passed per render so
   * the columns themselves stay stable.
   */
  render: (edit: T, readOnly: boolean, locked: boolean, context: C) => ReactNode;
  /** What the column sorts by; the edit's own `key` field when omitted. */
  sortValue?: (edit: T) => unknown;
};

/** A column's sort value: its own, else the edit's field of the same name when it's a plain value. */
function fieldSortValue<T>(field: DraftFieldColumn<T, never>, edit: T): unknown {
  if (field.sortValue) return field.sortValue(edit);
  const value = (edit as Record<string, unknown>)[field.key];
  return Array.isArray(value) ? value.join(", ") : value;
}
export function DraftFieldEditingTable<T extends DraftFieldEdit, C = undefined>({
  kind,
  fields,
  renderContext,
  renderEditor,
  edits,
  baseline,
  editor,
  disabled,
  checking,
  readOnlyNames = [],
  suggestions,
  toolbarEnd,
  changes,
  toolbarStart,
  onEdit,
  onAdd,
  onRemove,
}: DraftFieldTableProps<T> & {
  kind: "dimension" | "filter" | "relationship";
  fields: readonly DraftFieldColumn<T, C>[];
  renderContext?: C;
  renderEditor: (editor: DraftFieldRowEditor<T>, adding: boolean) => ReactNode;
}) {
  const [filter, setFilter] = useState("");
  const heading = useDatasetHeading();
  const [pendingDelete, setPendingDelete] = useState<{ index: number; edit: T } | null>(null);
  const columns = useMemo<DataTableColumnDef<Row<T>>[]>(
    () => [
      {
        id: "status",
        header: "",
        enableSorting: false,
        cell: ({ row }) =>
          // An unchanged row holds the dot's place, so a first edit doesn't widen the column.
          row.original.changed ? (
            <span
              aria-label="Unsaved change"
              className="block size-1.5 rounded-full bg-amber-500"
            />
          ) : (
            <span aria-hidden className="block size-1.5" />
          ),
      },
      ...fields.map((field) => ({
        id: field.key,
        header: field.label,
        accessorFn: (row: Row<T>) => fieldSortValue(field as DraftFieldColumn<T, never>, row.edit),
        cell: ({ row }: { row: { original: Row<T> } }) =>
          field.render(
            row.original.edit,
            row.original.readOnly,
            row.original.disabled || row.original.checking,
            row.original.context as C,
          ),
      })),
      {
        id: "actions",
        header: "",
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex justify-end">
            <MoreActionsMenu
              label={`Options for ${kind} ${row.original.edit.name}`}
              tooltip="Options"
              width="w-36"
            >
              <ActionMenuItem
                aria-label={`Edit ${kind} ${row.original.edit.name}`}
                disabled={row.original.disabled || row.original.readOnly}
                onSelect={row.original.editRow}
              >
                <RiEditLine aria-hidden />
                Edit
              </ActionMenuItem>
              <ActionMenuItem
                aria-label={`Delete ${kind} ${row.original.edit.name}`}
                destructive
                disabled={row.original.disabled || row.original.checking || row.original.readOnly}
                onSelect={row.original.remove}
              >
                <RiDeleteBinLine aria-hidden />
                Delete
              </ActionMenuItem>
            </MoreActionsMenu>
          </div>
        ),
      },
    ],
    [kind, fields],
  );
  const searchLabel = kind === "filter" ? "Search filters" : `Filter ${kind}s`;
  const rows = editor?.index === edits.length ? [...edits, editor.value] : edits;
  const data = rows
    .map((edit, index) => ({
      edit,
      index,
      changed: !baseline.some((item) => JSON.stringify(item) === JSON.stringify(edit)),
      readOnly: readOnlyNames.includes(edit.originalName ?? ""),
      disabled: disabled || Boolean(editor),
      checking,
      editRow: () => onEdit(index),
      remove: () => setPendingDelete({ index, edit }),
      context: renderContext,
    }))
    .filter(
      (row) =>
        row.index === editor?.index ||
        `${row.edit.name} ${row.edit.label}`.toLowerCase().includes(filter.toLowerCase()),
    );
  // Sorted here, not by the table: rows hold their order while one is edited.
  const [sorting, setSorting] = useState<SortState>([]);
  const sorted = useStableSort(data, {
    sorting,
    frozen: Boolean(editor),
    key: (row) => String(row.index),
    value: (row, id) => {
      const field = fields.find((candidate) => candidate.key === id);
      return field ? fieldSortValue(field as DraftFieldColumn<T, never>, row.edit) : undefined;
    },
  });
  const table = useTable({
    features: dataTableFeatures,
    data: sorted,
    columns,
    manualPagination: true,
    manualSorting: true,
    state: { sorting: [...sorting] },
    onSortingChange: (next) =>
      setSorting((current) => (typeof next === "function" ? next([...current]) : next)),
    getRowId: (row) => String(row.index),
  });
  const deleteIsCurrent =
    pendingDelete &&
    edits[pendingDelete.index] === pendingDelete.edit &&
    !disabled &&
    !checking &&
    !editor &&
    !readOnlyNames.includes(pendingDelete.edit.originalName ?? "");
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        {heading}
        <Input
          aria-label={searchLabel}
          placeholder={`${searchLabel}…`}
          className="ml-auto h-8 max-w-64 px-2 text-base"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <div className="flex items-center gap-2">
          {toolbarStart}
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={`Add ${kind}`}
            disabled={disabled || Boolean(editor)}
            onClick={() => {
              setFilter("");
              onAdd();
            }}
          >
            <RiAddLine className="size-3.5" />
            Add
          </Button>
          {toolbarEnd}
        </div>
      </div>
      {suggestions}
      <DataTableView
        table={table}
        pageScrollable
        ariaLabel={`Editable ${kind}s`}
        emptyMessage={filter ? `No matching ${kind}s.` : `No ${kind}s. Add one to get started.`}
        className={`min-w-0 max-w-full overflow-x-auto md:[&_table]:min-w-[700px] ${editor ? "max-md:[&_thead]:hidden max-md:[&_tbody>tr:not([data-field-editor])]:hidden" : ""}`}
        rowProps={(row) => ({ className: rowChangeClass(changes?.status(row.edit.name)) })}
        renderRowOverride={(row) =>
          row.index === editor?.index ? (
            <TableRow data-field-editor className="bg-accent-soft/40 hover:bg-accent-soft/40">
              <TableCell colSpan={columns.length} className="border-y border-accent/30 px-3 py-3">
                {renderEditor(editor, editor.index === edits.length)}
              </TableCell>
            </TableRow>
          ) : null
        }
      />
      <RemovedRows changes={changes} kind={kind} />
      <Dialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="pr-6 text-lg">Delete {pendingDelete?.edit.name}?</DialogTitle>
            <DialogDescription>
              This removes the {kind} from your draft and saves the deletion automatically.
              Definitions that use it must be updated first. Published data is unaffected.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              autoFocus
              onClick={() => setPendingDelete(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={!deleteIsCurrent}
              onClick={() => {
                if (deleteIsCurrent && pendingDelete) onRemove(pendingDelete.index);
                setPendingDelete(null);
              }}
            >
              Delete {kind}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
