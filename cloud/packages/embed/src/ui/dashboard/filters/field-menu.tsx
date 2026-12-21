"use client";

import { forwardRef, useRef, useState } from "react";
import {
  RiAddLine as Plus,
  RiCalendarLine as Calendar,
  RiFilter3Line as FilterIcon,
} from "@remixicon/react";
import { Button } from "../../button";
import { Popover, PopoverContent, PopoverTrigger } from "../../popover";
import { moveThroughList } from "./list-keys";
import { Kbd, MenuFoot, MenuItem, MenuSearch, Trailing } from "./menu";
import { DATE_CHIP, type FilterGroup } from "./types";

/**
 * "Filter" and its field menu (design "Filters", add filter): the fields the
 * tiles' datasets declare, grouped by dataset and searchable. ↵ in the search
 * picks the first match: Date only while the search is empty or starts it.
 * A field already in use opens its chip instead.
 */
export const FieldMenu = forwardRef<
  HTMLButtonElement,
  {
    groups: readonly FilterGroup[];
    /** Whether the date range is offered, i.e. some tile's dataset can be bounded by time. */
    dateAvailable: boolean;
    inUse: ReadonlySet<string>;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** A filter name, or `DATE_CHIP`. */
    onPick: (name: string) => void;
    /** Filters the dashboard suggests (its pinned ones), listed first. */
    suggested?: readonly string[];
    /**
     * The button's own text and accessible name, for a second menu beside the
     * first (e.g. adding to a filter group); it then has no F shortcut.
     */
    trigger?: { readonly text: string; readonly label: string };
  }
>(({ groups, dateAvailable, inUse, open, onOpenChange, onPick, suggested = [], trigger }, ref) => {
  const [search, setSearch] = useState("");
  const picked = useRef(false);
  const needle = search.trim().toLowerCase();
  const matches = (label: string) => label.toLowerCase().includes(needle);
  const shown = groups
    .map((group) => ({
      ...group,
      options: group.options.filter((option) => matches(option.label)),
    }))
    .filter((group) => group.options.length > 0);
  const showDate = dateAvailable && matches("Date");
  const labelOf = new Map(
    groups.flatMap((group) => group.options.map((option) => [option.name, option.label])),
  );
  const suggestions = suggested.filter(
    (name) => labelOf.has(name) && !inUse.has(name) && matches(labelOf.get(name)!),
  );
  // "a" or "e" is in "Date" too, but whoever types it means a field.
  const dateFirst = showDate && "date".startsWith(needle);
  const first = dateFirst
    ? DATE_CHIP
    : (suggestions[0] ?? shown[0]?.options[0]?.name ?? (showDate ? DATE_CHIP : undefined));
  const date = (
    <MenuItem
      role="option"
      aria-selected={false}
      className="mt-1.5"
      onClick={() => pick(DATE_CHIP)}
    >
      <Calendar aria-hidden className="text-muted-foreground" />
      Date
      {inUse.has(DATE_CHIP) ? <Trailing>In use</Trailing> : null}
    </MenuItem>
  );
  const pick = (name: string) => {
    picked.current = true;
    onPick(name);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setSearch("");
          picked.current = false;
        }
        onOpenChange(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          ref={ref}
          type="button"
          variant="ghost"
          size="sm"
          aria-keyshortcuts={trigger ? undefined : "F"}
          aria-label={trigger?.label}
          className="h-[26px] gap-1.5 px-2 text-base font-normal text-muted-foreground [&_svg]:size-3.5"
        >
          {trigger ? <Plus aria-hidden /> : <FilterIcon aria-hidden />}
          {trigger ? trigger.text : "Filter"}
          {trigger ? null : <Kbd>F</Kbd>}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Add filter"
        className="w-[280px] overflow-hidden rounded-lg p-0"
        // A picked field's chip opens next and takes focus.
        onCloseAutoFocus={(event) => {
          if (picked.current) event.preventDefault();
        }}
      >
        <div onKeyDown={moveThroughList}>
          <MenuSearch
            aria-label="Filter by"
            placeholder="Filter by…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !first) return;
              event.preventDefault();
              pick(first);
            }}
            trail={<Kbd>esc</Kbd>}
          />
          <div
            role="listbox"
            aria-label="Fields"
            className="max-h-[340px] overflow-y-auto px-1.5 pb-1.5"
          >
            {dateFirst ? date : null}
            {suggestions.length ? (
              <div role="group" aria-label="Suggested">
                <div
                  aria-hidden
                  className="px-2.5 pb-1 pt-2 text-xs font-semibold text-muted-foreground"
                >
                  Suggested
                </div>
                {suggestions.map((name) => (
                  <MenuItem
                    key={`suggested-${name}`}
                    role="option"
                    aria-selected={false}
                    onClick={() => pick(name)}
                  >
                    {labelOf.get(name)}
                  </MenuItem>
                ))}
              </div>
            ) : null}
            {shown.map((group) => (
              <div key={group.dataset} role="group" aria-label={group.label ?? group.dataset}>
                <div
                  aria-hidden
                  className="px-2.5 pb-1 pt-2 text-xs font-semibold text-muted-foreground"
                >
                  {group.label ?? group.dataset}
                </div>
                {group.options.map((option) => (
                  <MenuItem
                    key={option.name}
                    role="option"
                    aria-selected={false}
                    onClick={() => pick(option.name)}
                  >
                    {option.label}
                    {inUse.has(option.name) ? <Trailing>In use</Trailing> : null}
                  </MenuItem>
                ))}
              </div>
            ))}
            {showDate && !dateFirst ? date : null}
            {!showDate && shown.length === 0 ? (
              <p className="px-2 py-2 text-base text-muted-foreground">No fields match.</p>
            ) : null}
          </div>
          <MenuFoot>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            to move
            <Kbd>↵</Kbd>
            to pick
          </MenuFoot>
        </div>
      </PopoverContent>
    </Popover>
  );
});
FieldMenu.displayName = "FieldMenu";
