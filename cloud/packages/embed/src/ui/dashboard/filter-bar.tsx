"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import {
  RiAddLine as Plus,
  RiCloseLine as Remove,
  RiLockLine as Lock,
  RiZoomOutLine as ZoomOut,
} from "@remixicon/react";
import { Button, IconButton } from "../button";
import { entryKey } from "./lib/filter-groups";
import { chipOf, filterOfChip, type FilterChip as Chip } from "./lib/filter-value";
import {
  firstOperator,
  isNullCheck,
  isSharedGroup,
  shiftRange,
  type DashboardFilterOption,
  type SharedCondition,
  type SharedFilter,
  type SharedGroup,
} from "./lib/tile-query";
import { filtersAnything, sameView, type DashboardViewState } from "./lib/view-state";
import { DateChip } from "./filters/date-chip";
import { FieldMenu } from "./filters/field-menu";
import { FilterChip } from "./filters/filter-chip";
import { DATE_CHIP, type FilterGroup, type OpenMenu, type ValueLoader } from "./filters/types";

const MAX_FILTERS = 10;

const BROKEN = "No tile's dataset on Published declares this filter, so it isn't applied.";
const REFUSED = "This filter doesn't take this condition any more, so it isn't applied.";

/** A chip whose condition its filter no longer declares, e.g. from an old link. */
const refusedBy = (chip: Chip, option: DashboardFilterOption) =>
  !isNullCheck(chip.operator) &&
  option.operators.length > 0 &&
  !option.operators.includes(chip.operator);

/** A condition in a bar group: a chip, keyed so its menus and React's lists can find it. */
type BarCondition = { readonly key: string; readonly chip: Chip };
/** An "any of" group as the bar holds it: its conditions, some perhaps with no value yet. */
type GroupDraft = { readonly key: string; readonly conditions: readonly BarCondition[] };

const draftsOf = (groups: readonly SharedGroup[]): GroupDraft[] =>
  groups.map((group) => ({
    key: entryKey(),
    conditions: group.any.map((item) => ({ key: entryKey(), chip: chipOf(item) })),
  }));

/** The groups drafts apply: each condition with a value; a group with none applies nothing yet. */
const groupsOf = (drafts: readonly GroupDraft[]): SharedGroup[] =>
  drafts.flatMap((draft) => {
    const any = draft.conditions.flatMap((entry) => {
      const filter = filterOfChip(entry.chip);
      return filter ? [filter] : [];
    });
    return any.length ? [{ any }] : [];
  });

const plainOf = (filters: readonly SharedFilter[]) =>
  filters.filter((filter): filter is SharedCondition => !isSharedGroup(filter));

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    Boolean(target.closest("input, textarea, select, [role='dialog'], [role='menu']")));

/**
 * The dashboard's filters (design "Filters"): the viewer's own view
 * as chips. Filters apply as they're picked and change only this view, which
 * the URL keeps; members who can edit save it as the default view.
 * F opens the field menu and ⇧F clears every filter. One control undoes the
 * view: Reset back to a default that sets something, otherwise Clear.
 *
 * Chips hold together; "Any of" adds a group whose conditions match either
 * way, e.g. "plan is Pro or country is US". A group's chips are keyed
 * by entry, so one filter can be in a group and on the bar at once.
 */
export function FilterBar({
  view,
  defaults,
  groups,
  options,
  dateApplies,
  brokenFilters,
  loadValues,
  now,
  saving,
  onViewChange,
  onResetZoom,
  onSaveDefault,
  pinned = [],
  onUnpin,
  locked = [],
  shortcuts = true,
}: {
  view: DashboardViewState;
  /** The dashboard's saved filters and date range. */
  defaults: DashboardViewState;
  /** The fields the field menu offers, by dataset. */
  groups: readonly FilterGroup[];
  /** Every filter some tile's dataset declares, one per name. */
  options: readonly DashboardFilterOption[];
  /** Whether any tile's dataset has a time filter the date range can bound. */
  dateApplies: boolean;
  brokenFilters: readonly string[];
  loadValues: ValueLoader;
  now: Date;
  saving: boolean;
  onViewChange: (view: DashboardViewState) => void;
  /** Puts back the dates from before a chart was dragged across; absent unless one was. */
  onResetZoom?: () => void;
  /** Only for members who can edit the dashboard. */
  onSaveDefault?: () => void;
  /**
   * Filters the dashboard shows on the bar ready to pick, with no value yet:
   *each is a chip from the start, dashed until a value is picked.
   */
  pinned?: readonly string[];
  /** Takes a pinned filter off the dashboard (its owner); without it, × hides it for this visit. */
  onUnpin?: (name: string) => void;
  /** Filters the viewer can't remove, as words, e.g. the embedding page's own (decision 0015 §4). */
  locked?: readonly string[];
  /** F and ⇧F on the page; off where the page isn't the dashboard's own, e.g. embedded. */
  shortcuts?: boolean;
}) {
  // Chips the viewer added that have no value yet.
  const [pending, setPending] = useState<readonly Chip[]>([]);
  // Pinned chips the viewer removed from this view; Clear brings them back. A removed one
  // is suggested first in the Filter menu instead.
  const [dismissed, setDismissed] = useState<readonly string[]>([]);
  const [datePending, setDatePending] = useState(false);
  const [open, setOpen] = useState<OpenMenu>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  /** Which group's field menu is open, by its key. */
  const [groupMenu, setGroupMenu] = useState<string | null>(null);
  const filterButton = useRef<HTMLButtonElement>(null);

  // The view's groups as drafts, plus groups and conditions with no value yet;
  // read again when the view's groups change from outside (a link, Reset, the assistant).
  const viewGroups = view.filters.filter(isSharedGroup);
  const signature = JSON.stringify(viewGroups);
  // `previous` is the view's groups before this bar's last change: a location
  // that applies the change a render late still shows them, and isn't news.
  const [held, setHeld] = useState<{
    signature: string;
    previous: string | null;
    drafts: readonly GroupDraft[];
  }>(() => ({ signature, previous: null, drafts: draftsOf(viewGroups) }));
  let drafts = held.drafts;
  if (held.signature === signature) {
    if (held.previous !== null) setHeld({ ...held, previous: null });
  } else if (held.previous !== signature) {
    drafts = draftsOf(viewGroups);
    setHeld({ signature, previous: null, drafts });
  }

  const optionOf = (name: string) => options.find((option) => option.name === name);
  const plain = plainOf(view.filters);
  const applied = plain.map(chipOf);
  const set = [
    ...applied,
    ...pending.filter((chip) => !applied.some((item) => item.filter === chip.filter)),
  ];
  // Pinned filters lead, in their pinned order, set or not; only names some tile's dataset declares.
  const pins = [...new Set(pinned)].flatMap((name) => {
    const option = optionOf(name);
    if (!option?.operators.length) return [];
    const chip = set.find((item) => item.filter === name);
    if (chip) return [chip];
    return dismissed.includes(name)
      ? []
      : [{ filter: name, operator: firstOperator(option.operators), values: [] } satisfies Chip];
  });
  const chips = [...pins, ...set.filter((chip) => !pins.includes(chip))];
  const showDate = view.dateRange !== null || datePending;
  const inUse = new Set([...chips.map((chip) => chip.filter), ...(showDate ? [DATE_CHIP] : [])]);
  const full = chips.length + drafts.length >= MAX_FILTERS;
  const differs = !sameView(view, defaults);
  const resettable = differs && filtersAnything(defaults);
  const anything =
    filtersAnything(view) ||
    chips.some((chip) => chip.values.length > 0 || !pinned.includes(chip.filter)) ||
    drafts.length > 0 ||
    dismissed.length > 0 ||
    datePending;

  /** Whether a view entry is the bar's own chip for a filter (not a group that reads it). */
  const chipFor = (name: string) => (item: SharedFilter) =>
    !isSharedGroup(item) && item.filter === name;

  const warningOf = (chip: Chip) => {
    const option = optionOf(chip.filter);
    return !option || brokenFilters.includes(chip.filter)
      ? BROKEN
      : refusedBy(chip, option)
        ? REFUSED
        : undefined;
  };

  function change(chip: Chip) {
    const filter = filterOfChip(chip);
    const others = view.filters.filter((item) => !chipFor(chip.filter)(item));
    setPending((current) => [
      ...current.filter((item) => item.filter !== chip.filter),
      ...(filter ? [] : [chip]),
    ]);
    if (filter) {
      const at = view.filters.findIndex(chipFor(chip.filter));
      const filters =
        at === -1
          ? [...view.filters, filter]
          : view.filters.map((item, index) => (index === at ? filter : item));
      onViewChange({ ...view, filters });
    } else if (others.length !== view.filters.length) onViewChange({ ...view, filters: others });
  }

  function remove(name: string) {
    setPending((current) => current.filter((item) => item.filter !== name));
    // The owner takes a pinned filter off for good; anyone else hides it while they look.
    if (pinned.includes(name)) {
      if (onUnpin) onUnpin(name);
      else setDismissed((current) => [...new Set([...current, name])]);
    }
    if (open?.chip === name) setOpen(null);
    if (name === DATE_CHIP) {
      setDatePending(false);
      if (view.dateRange) onViewChange({ ...view, dateRange: null });
    } else if (view.filters.some(chipFor(name)))
      onViewChange({ ...view, filters: view.filters.filter((item) => !chipFor(name)(item)) });
    filterButton.current?.focus();
  }

  /**
   * Groups changed: held as drafts, and the view's groups replaced in place,
   * in order, with those that apply; a new one goes last.
   */
  function commitGroups(next: readonly GroupDraft[]) {
    const valued = groupsOf(next);
    setHeld({ signature: JSON.stringify(valued), previous: signature, drafts: [...next] });
    let at = 0;
    const filters = view.filters.flatMap((item): SharedFilter[] =>
      isSharedGroup(item) ? (at < valued.length ? [valued[at++]!] : []) : [item],
    );
    const result = [...filters, ...valued.slice(at)];
    if (JSON.stringify(result) !== JSON.stringify(view.filters))
      onViewChange({ ...view, filters: result });
  }

  /** One group's conditions changed. */
  const withGroup = (
    key: string,
    conditions: (current: readonly BarCondition[]) => BarCondition[],
  ) =>
    drafts.map((draft) =>
      draft.key === key ? { ...draft, conditions: conditions(draft.conditions) } : draft,
    );

  function addGroup() {
    setMenuOpen(false);
    if (full) return;
    const draft: GroupDraft = { key: entryKey(), conditions: [] };
    commitGroups([...drafts, draft]);
    setGroupMenu(draft.key);
  }

  /** A field picked in a group: its chip there opens, made first if the group hasn't one. */
  function pickInGroup(key: string, name: string) {
    setGroupMenu(null);
    const option = optionOf(name);
    const draft = drafts.find((item) => item.key === key);
    if (!option?.operators.length || !draft) return;
    const existing = draft.conditions.find((entry) => entry.chip.filter === name);
    if (existing) return setOpen({ chip: existing.key, menu: "values" });
    const added: BarCondition = {
      key: entryKey(),
      chip: { filter: name, operator: firstOperator(option.operators), values: [] },
    };
    commitGroups(withGroup(key, (current) => [...current, added]));
    setOpen({ chip: added.key, menu: "values" });
  }

  function removeFromGroup(key: string, condition: string) {
    if (open?.chip === condition) setOpen(null);
    commitGroups(withGroup(key, (current) => current.filter((entry) => entry.key !== condition)));
    filterButton.current?.focus();
  }

  function removeGroup(key: string) {
    const draft = drafts.find((item) => item.key === key);
    if (draft?.conditions.some((entry) => entry.key === open?.chip)) setOpen(null);
    commitGroups(drafts.filter((item) => item.key !== key));
    filterButton.current?.focus();
  }

  function pick(name: string) {
    setMenuOpen(false);
    if (name === DATE_CHIP) {
      if (!view.dateRange) setDatePending(true);
      setOpen({ chip: DATE_CHIP, menu: "values" });
      return;
    }
    const option = optionOf(name);
    if (!option?.operators.length) return;
    setDismissed((current) => current.filter((item) => item !== name));
    if (!inUse.has(name)) {
      if (full) return;
      setPending((current) => [
        ...current,
        { filter: name, operator: firstOperator(option.operators), values: [] },
      ]);
    }
    setOpen({ chip: name, menu: "values" });
  }

  function reset() {
    const groups = defaults.filters.filter(isSharedGroup);
    setHeld({ signature: JSON.stringify(groups), previous: signature, drafts: draftsOf(groups) });
    setPending([]);
    setDismissed([]);
    setDatePending(false);
    setOpen(null);
    onViewChange(defaults);
  }

  function clear() {
    setHeld({ signature: "[]", previous: signature, drafts: [] });
    setPending([]);
    setDismissed([]);
    setDatePending(false);
    setOpen(null);
    if (filtersAnything(view)) onViewChange({ ...view, filters: [], dateRange: null });
  }

  const latestClear = useRef(clear);
  useEffect(() => {
    latestClear.current = clear;
  });
  useEffect(() => {
    if (!shortcuts) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== "f" && event.key !== "F") return;
      if (typing(event.target)) return;
      event.preventDefault();
      if (event.shiftKey) latestClear.current();
      else setMenuOpen(true);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [shortcuts]);

  return (
    <div role="toolbar" aria-label="Filters" className="flex flex-wrap items-center gap-1.5">
      {/* First, so it stays put as filters are added after it. */}
      <FieldMenu
        ref={filterButton}
        groups={
          full
            ? groups.map((group) => ({
                ...group,
                options: group.options.filter((option) => inUse.has(option.name)),
              }))
            : groups
        }
        dateAvailable={dateApplies}
        inUse={inUse}
        open={menuOpen}
        onOpenChange={setMenuOpen}
        onPick={pick}
        suggested={dismissed.filter((name) => options.some((option) => option.name === name))}
      />
      {locked.map((text) => (
        <span
          key={text}
          title="Set by this page"
          className="inline-flex h-[26px] max-w-64 items-center gap-1 rounded-md bg-accent-soft px-2 text-base text-foreground [&_svg]:size-3 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
        >
          <Lock aria-label="Locked" />
          <span className="truncate">{text}</span>
        </span>
      ))}
      {showDate ? (
        <DateChip
          value={view.dateRange}
          now={now}
          open={open?.chip === DATE_CHIP}
          onOpen={(next) => setOpen(next ? { chip: DATE_CHIP, menu: "values" } : null)}
          onApply={(dateRange) => {
            setDatePending(false);
            onViewChange({ ...view, dateRange });
          }}
          onShift={(move) =>
            view.dateRange &&
            onViewChange({ ...view, dateRange: shiftRange(view.dateRange, now, move) })
          }
          onRemove={() => remove(DATE_CHIP)}
        />
      ) : null}
      {onResetZoom ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-[26px] gap-1.5 px-2 text-base font-normal [&_svg]:size-3.5"
          onClick={onResetZoom}
        >
          <ZoomOut aria-hidden />
          Reset zoom
        </Button>
      ) : null}
      {chips.map((chip) => (
        <FilterChip
          key={chip.filter}
          chip={chip}
          option={optionOf(chip.filter)}
          open={open?.chip === chip.filter ? open.menu : null}
          warning={warningOf(chip)}
          loadValues={loadValues}
          onOpen={(menu) => setOpen(menu ? { chip: chip.filter, menu } : null)}
          onChange={change}
          onRemove={() => remove(chip.filter)}
        />
      ))}
      {drafts.map((draft, index) => {
        const n = index + 1;
        return (
          <span
            key={draft.key}
            role="group"
            aria-label={`Any of group ${n}`}
            className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-md border border-dashed border-border-strong p-0.5"
          >
            <span className="px-1 text-base text-muted-foreground">Any of</span>
            {draft.conditions.map((entry, at) => (
              <Fragment key={entry.key}>
                {at > 0 ? <span className="text-base text-muted-foreground">or</span> : null}
                <FilterChip
                  chip={entry.chip}
                  option={optionOf(entry.chip.filter)}
                  open={open?.chip === entry.key ? open.menu : null}
                  warning={warningOf(entry.chip)}
                  loadValues={loadValues}
                  onOpen={(menu) => setOpen(menu ? { chip: entry.key, menu } : null)}
                  onChange={(chip) =>
                    commitGroups(
                      withGroup(draft.key, (current) =>
                        current.map((item) => (item.key === entry.key ? { ...item, chip } : item)),
                      ),
                    )
                  }
                  onRemove={() => removeFromGroup(draft.key, entry.key)}
                />
              </Fragment>
            ))}
            <FieldMenu
              groups={groups}
              dateAvailable={false}
              inUse={new Set(draft.conditions.map((entry) => entry.chip.filter))}
              open={groupMenu === draft.key}
              onOpenChange={(next) => setGroupMenu(next ? draft.key : null)}
              onPick={(name) => pickInGroup(draft.key, name)}
              trigger={{ text: "Condition", label: `Add a condition to group ${n}` }}
            />
            <IconButton
              type="button"
              variant="ghost"
              tooltip={`Remove group ${n}`}
              className="size-5 text-muted-foreground [&_svg]:size-3.5"
              onClick={() => removeGroup(draft.key)}
            >
              <Remove aria-hidden />
            </IconButton>
          </span>
        );
      })}
      {groups.length && !full ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Add an any-of filter group"
          className="h-[26px] gap-1.5 px-2 text-base font-normal text-muted-foreground [&_svg]:size-3.5"
          onClick={addGroup}
        >
          <Plus aria-hidden />
          Any of
        </Button>
      ) : null}
      <div className="ml-auto flex items-center gap-1 text-base text-muted-foreground">
        {resettable || anything ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-keyshortcuts={shortcuts && !resettable ? "Shift+F" : undefined}
            className="h-[26px] px-2 text-base font-normal text-muted-foreground"
            onClick={resettable ? reset : clear}
          >
            {resettable ? "Reset" : "Clear"}
          </Button>
        ) : null}
        {differs && onSaveDefault ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-[26px] px-2 text-base font-normal"
            disabled={saving}
            onClick={onSaveDefault}
          >
            Save as default view
          </Button>
        ) : null}
      </div>
    </div>
  );
}
