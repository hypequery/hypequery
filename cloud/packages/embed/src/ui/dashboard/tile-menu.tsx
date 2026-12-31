"use client";

import {
  RiArrowDownLine as Later,
  RiArrowUpLine as Earlier,
  RiDeleteBinLine as Remove,
  RiEqualizerLine as Change,
  RiEyeLine as Show,
  RiEyeOffLine as Hide,
  RiFileCopyLine as Duplicate,
  RiMoreLine as More,
  RiPencilLine as Rename,
} from "@remixicon/react";
import { CHART_KINDS } from "../index";
import { ActionMenuItem, ActionMenuSeparator } from "../action-menu";
import { Button, IconButton } from "../button";
import { Popover, PopoverContent, PopoverTrigger } from "../popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../tooltip";
import { SMALL_TILE_HEIGHT, type AnalysisTile, type TileLayout } from "./lib/document";
import type { DashboardEdit } from "./lib/edits";
import { cn } from "../utils";
import type { TileEditorTab } from "./tile-editor/tile-editor";
import { tileWidth, WIDTHS, type Width } from "./use-tile-resize";

const MenuItem = ActionMenuItem;
const Separator = ActionMenuSeparator;

type TileHeight = "s" | "m" | "t";
const HEIGHTS: readonly { h: TileHeight; name: string; text: string }[] = [
  { h: "s", name: "Small", text: "S" },
  { h: "m", name: "Medium", text: "M" },
  { h: "t", name: "Tall", text: "T" },
];

type Compare = NonNullable<AnalysisTile["compare"]> | null;
const COMPARES: readonly { value: Compare; name: string; text: string }[] = [
  { value: null, name: "Not compared", text: "Off" },
  { value: "previous-period", name: "Previous period", text: "Period" },
  { value: "previous-year", name: "Previous year", text: "Year" },
];

/** A row of choices in the menu, e.g. the tile's width: one is checked. */
function MenuChoices<T>({
  label,
  options,
  value,
  onSelect,
}: {
  label: string;
  options: readonly { value: T; name: string; text: string }[];
  value: T;
  onSelect: (value: T) => void;
}) {
  return (
    // Its own provider: the menu is portalled, and works wherever the tile is drawn.
    <TooltipProvider>
      <div role="group" aria-label={label} className="flex items-center gap-2 px-2 py-1">
        <span aria-hidden className="w-16 shrink-0 text-base text-muted-foreground">
          {label}
        </span>
        <div className="flex flex-1 rounded-md border border-border p-0.5">
          {options.map((option) => (
            <Tooltip key={option.name}>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  role="menuitemradio"
                  aria-checked={option.value === value}
                  aria-label={option.name}
                  onClick={() => onSelect(option.value)}
                  className={cn(
                    "h-auto flex-1 rounded-[4px] px-1 py-0.5 text-xs font-normal focus-visible:ring-offset-0",
                    option.value === value
                      ? "bg-accent-soft font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {option.text}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{option.name}</TooltipContent>
            </Tooltip>
          ))}
        </div>
      </div>
    </TooltipProvider>
  );
}

export function TileMenu({
  tile,
  index,
  count,
  disabled,
  open,
  onOpenChange,
  onRename,
  onChange,
  onEdit,
  compares = false,
}: {
  tile: AnalysisTile;
  index: number;
  count: number;
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRename: () => void;
  /** Opens the tile editor on a tab; absent where there's no field catalog to edit with. */
  onChange?: (tab: TileEditorTab) => void;
  /** Resolves whether the edit saved, where the page knows. */
  onEdit: (edit: DashboardEdit) => unknown;
  /** Whether the tile can be compared with an earlier period, so the menu offers it. */
  compares?: boolean;
}) {
  const run = (action: () => void) => () => {
    onOpenChange(false);
    action();
  };
  const width = tileWidth(tile);
  // Small is a set height; another height dragged by hand is none of the three.
  const height: TileHeight | null =
    tile.layout?.height === SMALL_TILE_HEIGHT
      ? "s"
      : tile.layout?.height
        ? null
        : tile.layout?.h === 2
          ? "t"
          : "m";
  const keepWidth = tile.layout?.w ? { w: tile.layout.w } : {};
  const resize = (layout: TileLayout) =>
    run(() => onEdit({ op: "set_tile_layout", tileId: tile.id, layout }))();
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
          <MenuItem onSelect={run(onRename)}>
            <Rename aria-hidden />
            Rename
          </MenuItem>
          <MenuItem
            onSelect={run(() =>
              onEdit({ op: "set_tile_title_hidden", tileId: tile.id, hidden: !tile.hideTitle }),
            )}
          >
            {tile.hideTitle ? <Show aria-hidden /> : <Hide aria-hidden />}
            {tile.hideTitle ? "Show title" : "Remove title"}
          </MenuItem>
          {onChange ? (
            // Data, filters and display are tabs of the one editor.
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
          <MenuChoices<Width>
            label="Width"
            options={WIDTHS.map(({ w, name, text }) => ({ value: w, name, text }))}
            value={width}
            onSelect={(w) => {
              if (w !== width) resize({ ...tile.layout, w });
            }}
          />
          {/* A KPI is a number: it has no height to give. */}
          {!CHART_KINDS[tile.chart.type].tile.tall ? null : (
            <MenuChoices<TileHeight | null>
              label="Height"
              options={HEIGHTS.map(({ h, name, text }) => ({ value: h, name, text }))}
              value={height}
              // Each drops a height dragged by hand.
              onSelect={(h) => {
                if (h === height) return;
                resize(
                  h === "s"
                    ? { ...keepWidth, height: SMALL_TILE_HEIGHT }
                    : h === "t"
                      ? { ...keepWidth, h: 2 }
                      : keepWidth,
                );
              }}
            />
          )}
          {/* Beside the earlier period of the dashboard's date range, where the tile can be. */}
          {compares || tile.compare ? (
            <MenuChoices<Compare>
              label="Compare"
              options={COMPARES}
              value={tile.compare ?? null}
              onSelect={(compare) => {
                if (compare === (tile.compare ?? null)) return;
                run(() => onEdit({ op: "set_tile_compare", tileId: tile.id, compare }))();
              }}
            />
          ) : null}
          <Separator />
          <MenuItem
            disabled={index === 0}
            onSelect={run(() => onEdit({ op: "move_tile", tileId: tile.id, position: index - 1 }))}
          >
            <Earlier aria-hidden />
            Move earlier
          </MenuItem>
          <MenuItem
            disabled={index === count - 1}
            onSelect={run(() => onEdit({ op: "move_tile", tileId: tile.id, position: index + 1 }))}
          >
            <Later aria-hidden />
            Move later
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
