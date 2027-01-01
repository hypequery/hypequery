"use client";

import {
  RiDeleteBinLine as Remove,
  RiEqualizerLine as Change,
  RiFileCopyLine as Duplicate,
  RiMoreLine as More,
} from "@remixicon/react";
import { ActionMenuItem, ActionMenuSeparator } from "../action-menu";
import { IconButton } from "../button";
import { Popover, PopoverContent, PopoverTrigger } from "../popover";
import type { AnalysisTile } from "./lib/document";
import type { DashboardEdit } from "./lib/edits";
import type { TileEditorTab } from "./tile-editor/tile-editor";

const MenuItem = ActionMenuItem;
const Separator = ActionMenuSeparator;

export function TileMenu({
  tile,
  disabled,
  open,
  onOpenChange,
  onChange,
  onEdit,
}: {
  tile: AnalysisTile;
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opens the tile editor on a tab; absent where there's no field catalog to edit with. */
  onChange?: (tab: TileEditorTab) => void;
  /** Resolves whether the edit saved, where the page knows. */
  onEdit: (edit: DashboardEdit) => unknown;
}) {
  const run = (action: () => void) => () => {
    onOpenChange(false);
    action();
  };
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <IconButton
          type="button"
          variant="ghost"
          tooltip={`Options for ${tile.title}`}
          className="size-7 shrink-0 text-muted-foreground [&_svg]:size-4"
          disabled={disabled}
        >
          <More aria-hidden />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-60 rounded-lg p-1">
        <div role="menu" aria-label={`Options for ${tile.title}`}>
          <p className="truncate px-2 pt-1 pb-1.5 text-xs text-muted-foreground">
            From <span className="font-mono">{tile.dataset}</span>
          </p>
          {onChange ? (
            // Everything about the tile itself is in the one editor; it is dragged to move or resize it.
            <MenuItem onSelect={run(() => onChange("data"))}>
              <Change aria-hidden />
              Edit tile
            </MenuItem>
          ) : null}
          <MenuItem onSelect={run(() => onEdit({ op: "duplicate_tile", tileId: tile.id }))}>
            <Duplicate aria-hidden />
            Duplicate
          </MenuItem>
          <Separator />
          <MenuItem
            destructive
            onSelect={run(() => onEdit({ op: "remove_tile", tileId: tile.id }))}
          >
            <Remove aria-hidden />
            Remove
          </MenuItem>
        </div>
      </PopoverContent>
    </Popover>
  );
}
