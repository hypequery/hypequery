"use client";

import { useEffect, useRef, useState } from "react";
import { RiAddLine as Plus } from "@remixicon/react";
import { Button } from "../../button";
import { Skeleton } from "../../skeleton";
import {
  OPERATOR_LABELS,
  parseFilterValue,
  type FilterChip,
  type Scalar,
} from "../lib/filter-value";
import { FILTER_VALUE_LIMIT, type DashboardFilterOption } from "../lib/tile-query";
import { moveThroughList } from "./list-keys";
import { CheckBox, MenuFoot, MenuItem, MenuSearch, Trailing } from "./menu";
import type { FilterValue, ValueLoader } from "./types";
import { ErrorNotice } from "../../error-notice";

type Listing =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly values: readonly FilterValue[] }
  | { readonly state: "unlisted" }
  | { readonly state: "error"; readonly message: string };

const text = (value: Scalar) => (value === null ? "empty" : String(value));
const numberFormat = new Intl.NumberFormat("en-US");

/** Reads a field's values once, when the list opens, so counts match the view it opened on. */
function useListing(name: string, loadValues: ValueLoader): Listing {
  const load = useRef(loadValues);
  const [listing, setListing] = useState<Listing>({ state: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    const pending = load.current(name, controller.signal);
    if (!pending) {
      setListing({ state: "unlisted" });
      return;
    }
    pending.then(
      (values) => setListing({ state: "ready", values }),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setListing({
          state: "error",
          message: error instanceof Error ? error.message : "The values could not load.",
        });
      },
    );
    return () => controller.abort();
  }, [name]);
  return listing;
}

/** How long typing pauses before the server is searched. */
export const SEARCH_DELAY_MS = 250;

type Search =
  | { readonly term: string; readonly state: "loading" }
  | { readonly term: string; readonly state: "ready"; readonly values: readonly FilterValue[] };

/**
 * Searches a field's values on the server once typing pauses, when
 * the list it opened with may not hold them all: the top 100 of a field with
 * a million values rarely has the one wanted. Null when the list is whole,
 * or the field can't be searched there.
 */
function useSearch(name: string, term: string, partial: boolean, loadValues: ValueLoader) {
  const load = useRef(loadValues);
  const [search, setSearch] = useState<Search | null>(null);
  useEffect(() => {
    if (!partial || !term) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const pending = load.current(name, controller.signal, term);
      if (!pending) return;
      setSearch({ term, state: "loading" });
      pending.then(
        (values) => setSearch({ term, state: "ready", values }),
        () => {
          // A failed search leaves the list's own filtering in place.
          if (!controller.signal.aborted) setSearch(null);
        },
      );
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [name, term, partial]);
  return partial && term && search?.term === term ? search : null;
}

/**
 * A chip's value list (design "Filters"): its field's values, most rows
 * first with their counts, searchable and multi-select. Values apply as
 * they're picked; Space toggles one and keeps the list open. A value the
 * list doesn't show can still be added as typed.
 */
export function ValueList({
  option,
  chip,
  loadValues,
  onToggle,
  onDone,
}: {
  option: DashboardFilterOption;
  chip: FilterChip;
  loadValues: ValueLoader;
  onToggle: (value: Scalar) => void;
  onDone: () => void;
}) {
  const listing = useListing(option.name, loadValues);
  const [search, setSearch] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const listed = listing.state === "ready" ? listing.values : [];
  // Picked values stay on the list, so they can be taken off again.
  const missing = chip.values
    .filter((value) => !listed.some((item) => item.value === value))
    .map((value) => ({ value, count: null }));
  const needle = search.trim().toLowerCase();
  const found = useSearch(
    option.name,
    search.trim(),
    listed.length >= FILTER_VALUE_LIMIT,
    loadValues,
  );
  // What the list opened with, then what the server found beyond it.
  const candidates = [
    ...missing,
    ...listed,
    ...(found?.state === "ready"
      ? found.values.filter(
          (item) =>
            !chip.values.includes(item.value) && !listed.some((at) => at.value === item.value),
        )
      : []),
  ];
  const shown = candidates.filter((item) => text(item.value).toLowerCase().includes(needle));
  const exact = shown.find((item) => text(item.value).toLowerCase() === needle);
  const counted = listed.some((item) => item.count !== null);

  function addTyped() {
    const parsed = parseFilterValue(option, "eq", search);
    if (!parsed.ok) return setProblem(parsed.message);
    onToggle(parsed.value as Scalar);
    setSearch("");
  }

  return (
    <div onKeyDown={moveThroughList}>
      <MenuSearch
        aria-label={`Search ${option.label} values`}
        placeholder="Search…"
        value={search}
        onChange={(event) => {
          setSearch(event.target.value);
          setProblem(null);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (needle && !exact) addTyped();
          else if (exact) onToggle(exact.value);
          else if (shown[0]) onToggle(shown[0].value);
        }}
        lead={
          <span className="flex shrink-0 items-center gap-1.5 text-base">
            <span className="font-medium text-foreground">{option.label}</span>
            {OPERATOR_LABELS[chip.operator]}
          </span>
        }
      />
      <div
        role="listbox"
        aria-multiselectable="true"
        aria-label={`${option.label} values`}
        aria-busy={listing.state === "loading" || found?.state === "loading" || undefined}
        className="max-h-72 overflow-y-auto p-1.5"
      >
        {shown.map((item) => {
          const on = chip.values.includes(item.value);
          return (
            <MenuItem
              key={text(item.value) + typeof item.value}
              role="option"
              aria-selected={on}
              onClick={() => onToggle(item.value)}
            >
              <CheckBox on={on} />
              <span className="truncate">{text(item.value)}</span>
              {item.count !== null ? <Trailing>{numberFormat.format(item.count)}</Trailing> : null}
            </MenuItem>
          );
        })}
        {needle && !exact ? (
          <MenuItem role="option" aria-selected={false} onClick={addTyped}>
            <Plus aria-hidden className="text-muted-foreground" />
            <span className="truncate">Add &ldquo;{search.trim()}&rdquo;</span>
          </MenuItem>
        ) : null}
        {listing.state === "loading" ? (
          <div role="status" aria-label="Loading values" className="space-y-1.5 px-2 py-1.5">
            {[0, 1, 2].map((row) => (
              <Skeleton key={row} className="h-4 w-full" />
            ))}
          </div>
        ) : listing.state === "error" ? (
          <ErrorNotice
            message={`${listing.message} Type a value to add it.`}
            className="px-2 py-1.5"
          />
        ) : listing.state === "unlisted" && !needle ? (
          <p className="px-2 py-1.5 text-base text-muted-foreground">Type a value to add it.</p>
        ) : listing.state === "ready" && shown.length === 0 && !needle ? (
          <p className="px-2 py-1.5 text-base text-muted-foreground">No values.</p>
        ) : null}
        {problem ? <p className="px-2 py-1 text-base text-destructive">{problem}</p> : null}
      </div>
      <MenuFoot>
        <span>
          {counted ? "Counts reflect the other filters" : "Values within a filter are OR"}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="ml-auto h-6 px-2 text-base"
          onClick={onDone}
        >
          Done
        </Button>
      </MenuFoot>
    </div>
  );
}
