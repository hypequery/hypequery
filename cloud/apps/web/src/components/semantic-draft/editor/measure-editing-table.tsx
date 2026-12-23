"use client";
import { useEffect, useState, type ReactNode } from "react";
import { useTable } from "@tanstack/react-table";
import { dataTableFeatures } from "@/components/ui/data-table-features";
import { useStableSort, type SortState } from "@/components/ui/use-stable-sort";
import { DataTableView } from "@/components/ui/data-table";
import { TableCell, TableRow } from "@/components/ui/table";
import type { RowChanges } from "@/lib/semantic-draft/review/row-changes";
import { RemovedRows, rowChangeClass } from "./row-changes";
import {
  measureEditingColumns as columns,
  type MeasureEditingRow,
} from "./measure-editing-columns";
import { DeleteRowDialog, EditingTableToolbar } from "./editing-table-parts";
import { MeasureRowForm } from "./measure-row-form";
import type { GateIssue } from "@/lib/semantic-draft/checks/gate-types";
import type { FormulaNode } from "@/lib/semantic-draft/contract/formula-builder";
import type { MeasureEdit } from "@/lib/semantic-draft/contract/measure-input";
import type { MeasureReferences } from "@/lib/semantic-draft/edits/measure-edit";
import { measureEditDisplay } from "@/components/semantic-draft/editor/measure-display";
import type { AnyMeasure } from "@/lib/contracts";

export type MeasureRowEditor = { index: number; value: MeasureEdit; expression?: FormulaNode };
export function MeasureEditingTable({
  suggestions,
  toolbarEnd,
  edits,
  stored,
  baseline,
  editor,
  columnNames,
  disabled,
  checking,
  valid,
  references,
  issues = [],
  datasetIndex,
  expression = null,
  onEdit,
  onChange,
  onApply,
  onCancel,
  onAdd,
  onRemove,
  changes,
  toolbarStart,
}: {
  /** With "Show changes" on: each row against Production, and what was removed. */
  changes?: RowChanges;
  /** Beside the Add button, e.g. the "Show changes" toggle. */
  toolbarStart?: ReactNode;
  suggestions?: ReactNode;
  /** After the Add button, e.g. the dataset's ⋯ menu. */
  toolbarEnd?: ReactNode;
  edits: readonly MeasureEdit[];
  /** The dataset's saved measures, for the fixed filters and merges rows don't edit. */
  stored?: readonly AnyMeasure[];
  baseline: readonly MeasureEdit[];
  editor: MeasureRowEditor | null;
  columnNames: readonly string[];
  disabled: boolean;
  checking: boolean;
  valid: boolean;
  references?: readonly MeasureReferences[];
  issues?: readonly GateIssue[];
  datasetIndex: number;
  expression?: FormulaNode | null;
  onEdit: (index: number) => void;
  onChange: (patch: Partial<MeasureEdit>, expression?: FormulaNode) => void;
  onApply: () => void;
  onCancel: () => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
}) {
  const [pendingDelete, setPendingDelete] = useState<{ index: number; edit: MeasureEdit } | null>(
    null,
  );
  const [filter, setFilter] = useState("");
  const [presence, setPresence] = useState<{
    source: readonly MeasureEdit[];
    datasetIndex: number;
    removed: { edit: MeasureEdit; index: number }[];
  }>({ source: edits, datasetIndex, removed: [] });
  if (presence.source !== edits || presence.datasetIndex !== datasetIndex) {
    const sameDataset = presence.datasetIndex === datasetIndex;
    const removed =
      sameDataset && edits.length < presence.source.length
        ? presence.source.flatMap((edit, index) =>
            edits.some((next) => next.name === edit.name) ? [] : [{ edit, index }],
          )
        : [];
    setPresence({
      source: edits,
      datasetIndex,
      removed: sameDataset
        ? [...presence.removed, ...removed].filter(
            (row) => !edits.some((edit) => edit.name === row.edit.name),
          )
        : [],
    });
  }
  useEffect(() => {
    if (!presence.removed.length) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(
      () => setPresence((current) => ({ ...current, removed: [] })),
      reduced ? 0 : 180,
    );
    return () => window.clearTimeout(timer);
  }, [presence.removed]);

  const rows = editor?.index === edits.length ? [...edits, editor.value] : edits;
  const present = rows.map((edit, index) => ({ edit, index, exiting: false }));
  for (const removed of presence.removed) {
    present.splice(Math.min(removed.index, present.length), 0, { ...removed, exiting: true });
  }
  const data: MeasureEditingRow[] = present
    .map(({ edit, index, exiting }) => ({
      edit,
      display: measureEditDisplay(edit, stored),
      index,
      exiting,
      changed: !baseline.some((original) => JSON.stringify(original) === JSON.stringify(edit)),
      disabled: disabled || Boolean(editor) || exiting,
      checking,
      editRow: () => onEdit(index),
      remove: () => setPendingDelete({ index, edit }),
    }))
    .filter(
      (row) =>
        row.index === editor?.index ||
        `${row.edit.name} ${row.edit.label}`.toLowerCase().includes(filter.toLowerCase()),
    );
  const rowId = (row: MeasureEditingRow) =>
    !row.exiting && editor?.index === edits.length && row.index === edits.length
      ? `new-measure:${datasetIndex}`
      : row.edit.name;
  // Sorted here, not by the table: rows hold their order while one is edited or leaving.
  const [sorting, setSorting] = useState<SortState>([]);
  const sorted = useStableSort(data, {
    sorting,
    frozen: Boolean(editor) || presence.removed.length > 0,
    key: (row) => (row.exiting ? `exiting:${row.edit.name}` : rowId(row)),
    value: (row, id) => {
      const column = columns.find((candidate) => candidate.id === id);
      return column && "accessorFn" in column ? column.accessorFn?.(row, 0) : undefined;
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
    // The new row's name changes while typing; keep its editor mounted until Apply/Cancel.
    getRowId: rowId,
  });
  const value = editor?.value;
  const deleteIsCurrent =
    pendingDelete !== null &&
    edits[pendingDelete.index] === pendingDelete.edit &&
    !disabled &&
    !checking &&
    !editor;
  return (
    <div className="min-w-0 space-y-3">
      <EditingTableToolbar
        searchLabel="Filter measures"
        filter={filter}
        onFilter={setFilter}
        addLabel="Add measure"
        addDisabled={disabled || Boolean(editor)}
        onAdd={onAdd}
        start={toolbarStart}
        end={toolbarEnd}
      />
      {suggestions}
      <DataTableView
        table={table}
        pageScrollable
        ariaLabel="Editable measures"
        emptyMessage={filter ? "No matching measures." : "No measures. Add one to get started."}
        className={`min-w-0 max-w-full overflow-x-auto md:[&_table]:min-w-[700px] ${editor ? "max-md:[&_thead]:hidden max-md:[&_tbody>tr:not([data-measure-editor])]:hidden" : ""}`}
        rowProps={(row) =>
          row.exiting
            ? { className: "animate-table-row-out pointer-events-none", "aria-hidden": true }
            : { className: rowChangeClass(changes?.status(row.edit.name)) }
        }
        renderRowOverride={(row) =>
          !row.exiting && row.index === editor?.index && value ? (
            <TableRow data-measure-editor className="bg-accent-soft/40 hover:bg-accent-soft/40">
              <TableCell colSpan={columns.length} className="border-y border-accent/30 px-3 py-3">
                <MeasureRowForm
                  key={`${datasetIndex}:${editor.index}`}
                  initial={value}
                  adding={editor.index === edits.length}
                  measures={edits
                    .filter((_, index) => index !== editor.index)
                    .map((edit) => ({ name: edit.name, label: edit.label }))}
                  columnNames={columnNames}
                  disabled={disabled}
                  checking={checking}
                  valid={valid}
                  issues={issues}
                  datasetIndex={datasetIndex}
                  rowIndex={editor.index}
                  expression={editor.expression ?? expression}
                  references={references?.[editor.index]}
                  onChange={onChange}
                  onApply={onApply}
                  onCancel={onCancel}
                />
              </TableCell>
            </TableRow>
          ) : null
        }
      />
      <RemovedRows changes={changes} kind="measure" />
      <DeleteRowDialog
        kind="measure"
        name={pendingDelete?.edit.name ?? null}
        description="This removes the measure from your draft and saves the deletion automatically. Production data is unaffected."
        canDelete={deleteIsCurrent}
        onDelete={() => pendingDelete && onRemove(pendingDelete.index)}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
}
