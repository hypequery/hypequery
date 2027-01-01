"use client";

import { Fragment, useRef, useState, type ReactNode } from "react";
import { RiAddLine as Plus, RiCloseLine as Remove } from "@remixicon/react";
import { Button, IconButton } from "../../button";
import type { QueryFilter } from "../lib/document";
import { describeFilter } from "../../describe-query";
import {
  entryKey,
  filterTreeOf,
  filtersOfTree,
  isDateChip,
  type ConditionChip,
  type ConditionEntry,
  type FilterEntry,
  type FilterJoin,
  type FixedEntry,
  type GroupEntry,
} from "../lib/filter-groups";
import { chipOf, chipValueText, OPERATOR_LABELS } from "../lib/filter-value";
import { dateConditionOf, tileDateFilters, tileDateRangeLabel } from "../lib/tile-dates";
import {
  conditionsOf,
  firstOperator,
  sharedFilterOf,
  type DashboardDatasetFilters,
  type DateRange,
  type SharedCondition,
  type SharedFilter,
} from "../lib/tile-query";
import { FieldMenu } from "../filters/field-menu";
import { FilterChip } from "../filters/filter-chip";
import type { OpenMenu, ValueLoader } from "../filters/types";
import { DateConditionChip } from "./date-condition";
import { FieldChip } from "./field-chip";
import { OptionSection, Segmented } from "./option-controls";

/**
 * A tile's own filters, edited as the dashboard's chips are: pick a
 * filter, its condition and values. They hold together with the dashboard's
 * filters, which the tile takes unless told otherwise below.
 */

/** The dashboard's filters as a viewer sees them now, for a tile's Filters tab. */
export type DashboardFiltersInView = {
  readonly view: {
    readonly filters: readonly SharedFilter[];
    readonly dateRange: DateRange | null;
  };
  /** Filters on the bar ready to pick, with no value yet. */
  readonly pinned: readonly string[];
  readonly label: (name: string) => string;
};

function describeCondition(filter: SharedCondition, labelOf: (name: string) => string) {
  const chip = chipOf(filter);
  const text = chipValueText(chip);
  return `${labelOf(filter.filter)} ${OPERATOR_LABELS[chip.operator]}${text ? ` ${text}` : ""}`;
}

/** A dashboard filter as text, e.g. "Plan is pro", or "Plan is Pro or Country is US" for a group. */
export function describeSharedFilter(filter: SharedFilter, labelOf: (name: string) => string) {
  return conditionsOf(filter)
    .map((item) => describeCondition(item, labelOf))
    .join(" or ");
}

/**
 * A tile filter as text, e.g. "plan is pro", "Created is Last 90 days", or
 * "(country is “US” or device is “mobile”)" for a group.
 */
export function describeTileFilter(filter: QueryFilter, labelOf: (name: string) => string) {
  const date = dateConditionOf(filter);
  if (date?.date) return `${labelOf(date.filter)} is ${tileDateRangeLabel(date.date)}`;
  const shared = sharedFilterOf(filter);
  if (!shared) return describeFilter(filter, labelOf);
  const chip = chipOf(shared);
  const text = chipValueText(chip);
  return `${labelOf(shared.filter)} ${OPERATOR_LABELS[chip.operator]}${text ? ` ${text}` : ""}`;
}

/**
 * Filter chips over one dataset's declared filters: pick a filter, its
 * condition and values. The tile's own filters use it, and so does a
 * measure's own filter.
 *
 * With `allowGroups` (the tile's own filters) the conditions match
 * all or any, and groups of conditions match their own way. A measure's
 * filter takes plain comparisons, AND-ed, so it never offers them.
 *
 * With `dates` (the tile's own filters) a timestamp filter is a date
 * condition: a relative range or fixed days. Without it timestamp filters
 * aren't offered: Core refuses a time field inside a measure's filter
 * ("bound time with the query's filters").
 */
export function FilterConditions({
  catalog,
  filters,
  onFilters,
  loadValues,
  label,
  allowGroups = false,
  dates,
  opensToPick = false,
}: {
  /** The filters the dataset offers; none when it has no catalog. */
  catalog: DashboardDatasetFilters | undefined;
  filters: readonly QueryFilter[];
  onFilters: (filters: QueryFilter[]) => void;
  loadValues: ValueLoader;
  /** The toolbar's name, e.g. "Tile filters". */
  label: string;
  /** Opened to add a condition: with none yet, the list of fields opens at once. */
  opensToPick?: boolean;
  /** Offer "all of" / "any of" and groups of conditions. */
  allowGroups?: boolean;
  /** Offer date conditions on these timestamp filters (`tileDateFilters`); none when absent. */
  dates?: {
    readonly filters: ReadonlyMap<string, { readonly relative: boolean }>;
    /** The tile's timezone, which a relative range resolves in; UTC when absent. */
    readonly timezone?: string | null;
  };
}) {
  const options = (catalog?.filters ?? []).filter(
    (option) => dates !== undefined || option.type !== "timestamp",
  );
  const optionOf = (name: string) => options.find((option) => option.name === name);
  const labelOf = (name: string) => optionOf(name)?.label ?? name;
  // What the chips hold: the saved filters, plus conditions with no value yet
  // and empty groups. Read again when the filters or the catalog change from outside.
  const signature = JSON.stringify(filters);
  const catalogKey = catalog
    ? `${catalog.dataset}:${options.map((option) => option.name).join(",")}`
    : "";
  const dated = dates ? (name: string) => dates.filters.has(name) : undefined;
  const read = () =>
    filterTreeOf(filters, (name) => Boolean(optionOf(name)), {
      groups: allowGroups,
      ...(dated ? { dated } : {}),
    });
  const [held, setHeld] = useState(() => ({ signature, catalogKey, tree: read() }));
  let tree = held.tree;
  if (held.signature !== signature || held.catalogKey !== catalogKey) {
    tree = read();
    setHeld({ signature, catalogKey, tree });
  }
  const [open, setOpen] = useState<OpenMenu>(null);
  /** Whose field menu is open: the toolbar's (`TOP`) or a group's, by its key. */
  const [menuOpen, setMenuOpen] = useState<string | null>(
    opensToPick && !filters.length && options.length ? TOP : null,
  );
  const button = useRef<HTMLButtonElement>(null);

  function commit(entries: readonly FilterEntry[], join: FilterJoin = tree.join) {
    const next = { join, entries };
    const saved = filtersOfTree(next);
    setHeld({ signature: JSON.stringify(saved), catalogKey, tree: next });
    onFilters(saved);
  }

  /** The entries with one condition, wherever it is, changed or (with null) removed. */
  function withCondition(key: string, chip: ConditionChip | null) {
    const each = (entry: ConditionEntry) =>
      entry.key !== key ? [entry] : chip ? [{ ...entry, chip }] : [];
    return tree.entries.flatMap((entry): FilterEntry[] =>
      entry.kind === "condition"
        ? each(entry)
        : entry.kind === "group"
          ? [{ ...entry, conditions: entry.conditions.flatMap(each) }]
          : [entry],
    );
  }

  function remove(key: string) {
    if (open?.chip === key) setOpen(null);
    commit(withCondition(key, null));
    button.current?.focus();
  }

  /** A picked field: its chip in that list opens, made first if the list hasn't one. */
  function pick(list: string, name: string) {
    setMenuOpen(null);
    const option = optionOf(name);
    if (!option) return;
    const group = tree.entries.find(
      (entry): entry is GroupEntry => entry.kind === "group" && entry.key === list,
    );
    const siblings = group
      ? group.conditions
      : tree.entries.filter((entry) => entry.kind === "condition");
    const existing = siblings.find((entry) => entry.chip.filter === name);
    if (existing) return setOpen({ chip: existing.key, menu: "values" });
    const added: ConditionEntry = {
      kind: "condition",
      key: entryKey(),
      chip: dated?.(name)
        ? { filter: name, date: null }
        : { filter: name, operator: firstOperator(option.operators), values: [] },
    };
    commit(
      group
        ? tree.entries.map((entry) =>
            entry === group ? { ...group, conditions: [...group.conditions, added] } : entry,
          )
        : [...tree.entries, added],
    );
    setOpen({ chip: added.key, menu: "values" });
  }

  function addGroup() {
    // A group joins the other way from the list it's in: "plan is Pro, and any of …".
    const group: GroupEntry = {
      kind: "group",
      key: entryKey(),
      join: tree.join === "and" ? "or" : "and",
      conditions: [],
    };
    commit([...tree.entries, group]);
    setMenuOpen(group.key);
  }

  const chipOfEntry = (entry: ConditionEntry) => {
    const { chip } = entry;
    if (isDateChip(chip))
      return (
        <DateConditionChip
          key={entry.key}
          chip={chip}
          label={labelOf(chip.filter)}
          relative={dates?.filters.get(chip.filter)?.relative ?? false}
          timezone={dates?.timezone}
          open={open?.chip === entry.key}
          onOpen={(next) => setOpen(next ? { chip: entry.key, menu: "values" } : null)}
          onChange={(next) => commit(withCondition(entry.key, next))}
          onRemove={() => remove(entry.key)}
        />
      );
    return (
      <FilterChip
        key={entry.key}
        chip={chip}
        option={optionOf(entry.chip.filter)}
        open={open?.chip === entry.key ? open.menu : null}
        loadValues={loadValues}
        onOpen={(menu) => setOpen(menu ? { chip: entry.key, menu } : null)}
        onChange={(next) => commit(withCondition(entry.key, next))}
        onRemove={() => remove(entry.key)}
      />
    );
  };
  /** Items with "and" or "or" between them, where conditions can match either way. */
  const joinedBy = (join: FilterJoin, items: { key: string; node: ReactNode }[]) =>
    items.map((item, index) => (
      <Fragment key={item.key}>
        {allowGroups && index > 0 ? (
          <span className="text-base text-muted-foreground">{join}</span>
        ) : null}
        {item.node}
      </Fragment>
    ));
  const groups = tree.entries.filter((entry) => entry.kind === "group");
  const groupOf = (entry: GroupEntry) => {
    const n = groups.indexOf(entry) + 1;
    return (
      <span
        role="group"
        aria-label={`Filter group ${n}`}
        className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-md border border-dashed border-border-strong p-0.5"
      >
        <Segmented
          label={`Group ${n} matches`}
          value={entry.join}
          options={JOIN_OPTIONS}
          onChange={(join) =>
            commit(
              tree.entries.map((item) =>
                item === entry ? { ...entry, join: join ?? entry.join } : item,
              ),
            )
          }
        />
        {joinedBy(
          entry.join,
          entry.conditions.map((condition) => ({
            key: condition.key,
            node: chipOfEntry(condition),
          })),
        )}
        <FieldMenu
          groups={[{ dataset: catalog!.dataset, options }]}
          dateAvailable={false}
          inUse={new Set(entry.conditions.map((condition) => condition.chip.filter))}
          open={menuOpen === entry.key}
          onOpenChange={(next) => setMenuOpen(next ? entry.key : null)}
          onPick={(name) => pick(entry.key, name)}
          trigger={{ text: "Condition", label: `Add a condition to group ${n}` }}
        />
        <IconButton
          type="button"
          variant="ghost"
          tooltip={`Remove group ${n}`}
          className="size-5 text-muted-foreground [&_svg]:size-3.5"
          onClick={() => {
            commit(tree.entries.filter((item) => item !== entry));
            button.current?.focus();
          }}
        >
          <Remove aria-hidden />
        </IconButton>
      </span>
    );
  };
  const fixedOf = (entry: FixedEntry) => (
    <span className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-base">
      {describeTileFilter(entry.filter, labelOf)}
      <IconButton
        type="button"
        variant="ghost"
        tooltip={`Remove ${describeTileFilter(entry.filter, labelOf)}`}
        className="size-5 text-muted-foreground [&_svg]:size-3.5"
        onClick={() => commit(tree.entries.filter((item) => item !== entry))}
      >
        <Remove aria-hidden />
      </IconButton>
    </span>
  );
  // Text first, as before groups: what the chips can't show, then the chips.
  const ordered = allowGroups
    ? tree.entries
    : [
        ...tree.entries.filter((entry) => entry.kind === "fixed"),
        ...tree.entries.filter((entry) => entry.kind !== "fixed"),
      ];

  return (
    <div className="space-y-2">
      {allowGroups && catalog && tree.entries.length >= 2 ? (
        <div className="flex items-center gap-2 text-base text-muted-foreground">
          Match
          <Segmented
            label={`${label} match`}
            value={tree.join}
            options={JOIN_OPTIONS}
            onChange={(join) => commit(tree.entries, join ?? tree.join)}
          />
          of these
        </div>
      ) : null}
      <div role="toolbar" aria-label={label} className="flex flex-wrap items-center gap-1.5">
        {/* First, as on the dashboard's filter bar: it stays put as filters are added after it. */}
        {catalog ? (
          <FieldMenu
            ref={button}
            groups={[{ dataset: catalog.dataset, options }]}
            dateAvailable={false}
            inUse={
              new Set(
                tree.entries.flatMap((entry) =>
                  entry.kind === "condition" ? [entry.chip.filter] : [],
                ),
              )
            }
            open={menuOpen === TOP}
            onOpenChange={(next) => setMenuOpen(next ? TOP : null)}
            onPick={(name) => pick(TOP, name)}
            {...(opensToPick ? { trigger: { text: "Condition", label: "Add a condition" } } : {})}
          />
        ) : (
          <span className="text-base text-muted-foreground">
            This dataset has no fields to filter by.
          </span>
        )}
        {joinedBy(
          tree.join,
          ordered.map((entry) => ({
            key: entry.key,
            node:
              entry.kind === "condition"
                ? chipOfEntry(entry)
                : entry.kind === "group"
                  ? groupOf(entry)
                  : fixedOf(entry),
          })),
        )}
        {allowGroups && catalog ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="Add a filter group"
            className="h-[26px] gap-1.5 px-2 text-base font-normal text-muted-foreground [&_svg]:size-3.5"
            onClick={addGroup}
          >
            <Plus aria-hidden />
            Group
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** The toolbar's own field menu, beside the groups' (keyed by entry). */
const TOP = "top";
const JOIN_OPTIONS = [
  { value: "and", label: "All" },
  { value: "or", label: "Any" },
] as const satisfies readonly { value: FilterJoin; label: string }[];

export function TileFiltersEditor({
  catalog,
  filters,
  onFilters,
  loadValues,
  ignoreFilters,
  ignoreDateRange,
  onScope,
  ignoreDashboardFilters = false,
  onIgnoreDashboardFilters,
  dashboard,
  timeKeys,
  timezone,
}: {
  /** The filters the tile's dataset offers; none when it has no catalog. */
  catalog: DashboardDatasetFilters | undefined;
  filters: readonly QueryFilter[];
  onFilters: (filters: QueryFilter[]) => void;
  loadValues: ValueLoader;
  ignoreFilters: readonly string[];
  ignoreDateRange: boolean;
  onScope: (ignoreFilters: string[], ignoreDateRange: boolean) => void;
  /** No dashboard filter narrows the tile, now or as they change. */
  ignoreDashboardFilters?: boolean;
  onIgnoreDashboardFilters?: (ignore: boolean) => void;
  /** The dashboard's filters as the viewer sees them; absent outside a dashboard (a chat answer). */
  dashboard?: DashboardFiltersInView;
  /** The dataset's time axes (its time field, alternates), which take relative ranges. */
  timeKeys?: readonly string[];
  /** The tile's timezone, which a relative range resolves in; UTC when absent. */
  timezone?: string | null;
}) {
  // A filter turned back on, from the exceptions a tile kept (chat may set them one by one).
  const restore = (name: string) =>
    onScope(
      ignoreFilters.filter((item) => item !== name),
      ignoreDateRange,
    );
  return (
    <div className="space-y-3">
      <OptionSection
        title="This tile's filters"
        info="Saved with the tile; viewers can't change them. Dashboard filters also apply, except on fields filtered here."
      >
        <FilterConditions
          catalog={catalog}
          filters={filters}
          onFilters={onFilters}
          loadValues={loadValues}
          label="Tile filters"
          allowGroups
          dates={{ filters: tileDateFilters(catalog, timeKeys), timezone }}
        />
      </OptionSection>
      {dashboard ? (
        <OptionSection title="Dashboard filters">
          <Segmented
            label="Apply or ignore dashboard filters"
            value={ignoreDashboardFilters ? "ignore" : "apply"}
            options={[
              { value: "apply", label: "Apply" },
              { value: "ignore", label: "Ignore" },
            ]}
            onChange={(value) => value && onIgnoreDashboardFilters?.(value === "ignore")}
          />
          {!ignoreDashboardFilters && (ignoreDateRange || ignoreFilters.length) ? (
            <div
              role="group"
              aria-label="Not applied"
              className="flex flex-wrap items-center gap-1.5 text-base"
            >
              <span className="text-muted-foreground">except</span>
              {ignoreDateRange ? (
                <FieldChip label="Date range" onRemove={() => onScope([...ignoreFilters], false)} />
              ) : null}
              {ignoreFilters.map((name) => (
                <FieldChip
                  key={name}
                  label={dashboard.label(name)}
                  onRemove={() => restore(name)}
                />
              ))}
            </div>
          ) : null}
        </OptionSection>
      ) : null}
    </div>
  );
}
