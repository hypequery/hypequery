"use client";
import type { ReactNode } from "react";
import { RiAddLine, RiDeleteBinLine, RiEditLine } from "@remixicon/react";
import { useDatasetHeading } from "@/components/datasets/dataset-heading";
import { ActionMenuItem, MoreActionsMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

// What the draft editor's tables (measures, dimensions, filters, relationships) share.

/** Marks a row with unsaved changes. Others hold its place, so a first edit doesn't widen the column. */
export const UnsavedDot = ({ changed }: { changed: boolean }) =>
  changed ? (
    <span aria-label="Unsaved change" className="block size-1.5 rounded-full bg-amber-500" />
  ) : (
    <span aria-hidden className="block size-1.5" />
  );

/** A row's ⋯ menu: Edit and Delete. */
export function RowOptions({
  name,
  editDisabled,
  deleteDisabled,
  onEdit,
  onDelete,
}: {
  /** As the menu's labels say it, e.g. `revenue` or `filter status`. */
  name: string;
  editDisabled: boolean;
  deleteDisabled: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex justify-end">
      <MoreActionsMenu label={`Options for ${name}`} tooltip="Options" width="w-36">
        <ActionMenuItem aria-label={`Edit ${name}`} disabled={editDisabled} onSelect={onEdit}>
          <RiEditLine aria-hidden />
          Edit
        </ActionMenuItem>
        <ActionMenuItem
          aria-label={`Delete ${name}`}
          destructive
          disabled={deleteDisabled}
          onSelect={onDelete}
        >
          <RiDeleteBinLine aria-hidden />
          Delete
        </ActionMenuItem>
      </MoreActionsMenu>
    </div>
  );
}

/** Above the table: the dataset's heading, a name filter and Add. */
export function EditingTableToolbar({
  searchLabel,
  filter,
  onFilter,
  addLabel,
  addDisabled,
  onAdd,
  start,
  end,
}: {
  searchLabel: string;
  filter: string;
  onFilter: (filter: string) => void;
  addLabel: string;
  addDisabled: boolean;
  onAdd: () => void;
  /** Beside the Add button, e.g. the "Show changes" toggle. */
  start?: ReactNode;
  /** After the Add button, e.g. the dataset's ⋯ menu. */
  end?: ReactNode;
}) {
  const heading = useDatasetHeading();
  return (
    <div className="flex flex-wrap items-center gap-3">
      {heading}
      <Input
        aria-label={searchLabel}
        placeholder={`${searchLabel}…`}
        className="ml-auto h-8 max-w-64 px-2 text-base"
        value={filter}
        onChange={(event) => onFilter(event.target.value)}
      />
      <div className="flex items-center gap-2">
        {start}
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={addLabel}
          disabled={addDisabled}
          onClick={() => {
            // The new row must show, whatever was being searched for.
            onFilter("");
            onAdd();
          }}
        >
          <RiAddLine className="size-3.5" />
          Add
        </Button>
        {end}
      </div>
    </div>
  );
}

/** Asks before a row is deleted; the deletion then saves with the draft. */
export function DeleteRowDialog({
  kind,
  name,
  description,
  canDelete,
  onDelete,
  onClose,
}: {
  /** What a row is, e.g. `measure`. */
  kind: string;
  /** The row asked about, or null while nothing is. */
  name: string | null;
  description: ReactNode;
  /** False once the row or the table changed since it was asked. */
  canDelete: boolean;
  onDelete: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={name !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="pr-6 text-lg">Delete {name}?</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" autoFocus onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={!canDelete}
            onClick={() => {
              if (canDelete) onDelete();
              onClose();
            }}
          >
            Delete {kind}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
