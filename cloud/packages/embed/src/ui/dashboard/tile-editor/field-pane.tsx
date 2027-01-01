"use client";

import { useState, type ReactNode } from "react";
import {
  RiAddLine as Add,
  RiCheckLine as Picked,
  RiCloseLine as Close,
  RiEqualizerLine as Options,
  RiFilter3Fill as Filtered,
  RiFilter3Line as Filter,
  RiSearchLine as Search,
} from "@remixicon/react";
import { IconButton } from "../../button";
import { Input } from "../../input";
import { Popover, PopoverContent, PopoverTrigger } from "../../popover";
import { cn } from "../../utils";
import { BESIDE_ROW, BESIDE_ROW_INNER, FieldOptionsButton, type FieldOptions } from "./field-chip";
import { filterGroups, type FieldGroup, type FieldOption } from "./field-options";

/** A picked measure's own filter, opened from its row. */
export type PaneFilter = {
  /** Why it can't take one: the button shows greyed, saying so. */
  readonly blocked: string | null;
  /** What it keeps, e.g. "Plan is “pro”"; null while it has no condition. */
  readonly summary: string | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly content: ReactNode;
};

/** A field as picked. A measure may be picked twice: on its own, and with its own filter. */
export type PaneEntry = {
  readonly name: string;
  readonly label: string;
  /** How it is picked, under its name, e.g. a date's "By day". */
  readonly note?: string | undefined;
  readonly onRemove: () => void;
  readonly options?: FieldOptions | undefined;
  readonly filter?: PaneFilter | undefined;
};

/** One kind of field the pane lists: what is picked, and what picking another does. */
export type PaneSection = {
  /** "Measures" or "Group by", its heading. */
  readonly title: string;
  readonly groups: readonly FieldGroup[];
  /** How a field is picked now; empty when it isn't. */
  readonly entriesOf: (name: string) => readonly PaneEntry[];
  readonly onPick: (name: string) => void;
  /** Fields not to offer, e.g. a timestamp under a grain. */
  readonly hidden?: ReadonlySet<string>;
  /** Why nothing more can be picked; picked fields can still be removed. */
  readonly disabledReason?: string | null;
  /** Picked fields the dataset no longer has, which can only be removed. */
  readonly missing?: readonly PaneEntry[];
  /** What was made from these fields rather than picked, e.g. ratios, as rows. */
  readonly made?: ReactNode;
  /** Makes another: "Ratio of two measures". */
  readonly action?: {
    readonly label: string;
    /** Why it can't be made now: it shows greyed, saying so on hover. */
    readonly reason: string | null;
    readonly onSelect: () => void;
  };
};

const ROW =
  "flex w-full min-w-0 flex-1 items-start gap-2 rounded-[5px] px-2 py-1 text-left text-base outline-none hover:bg-accent-soft focus-visible:ring-2 focus-visible:ring-ring";
const ROW_ICON = "mt-[3px] size-3.5 shrink-0";
const ROW_BUTTON =
  "mt-0.5 grid size-6 shrink-0 place-items-center rounded-sm text-muted-foreground hover:text-foreground [&_svg]:size-3.5";

function PaneFilterButton({ label, filter }: { label: string; filter: PaneFilter }) {
  return (
    <Popover open={filter.open} onOpenChange={filter.onOpenChange}>
      <PopoverTrigger asChild>
        <IconButton
          type="button"
          variant="ghost"
          tooltip={filter.blocked ?? `Filter ${label}`}
          aria-label={`Filter ${label}`}
          disabled={Boolean(filter.blocked)}
          className={cn(ROW_BUTTON, filter.summary && "text-accent hover:text-accent")}
        >
          {filter.summary ? <Filtered aria-hidden /> : <Filter aria-hidden />}
        </IconButton>
      </PopoverTrigger>
      <PopoverContent
        {...BESIDE_ROW_INNER}
        aria-label={`Filter ${label}`}
        className="w-[min(24rem,calc(100vw-2rem))] rounded-lg p-3"
      >
        {filter.content}
      </PopoverContent>
    </Popover>
  );
}

/** A picked field: press it to take it out. What is set on it reads under its name. */
function PickedRow({ option, entry }: { option: FieldOption; entry: PaneEntry }) {
  const { options, filter } = entry;
  const set = [entry.note, filter?.summary, options?.summary].filter(Boolean).join(" · ");
  return (
    <div className="flex items-start rounded-[5px] bg-accent-soft pr-0.5">
      <button
        type="button"
        aria-label={entry.label}
        aria-pressed
        title={option.description ?? option.name}
        className={cn(ROW, "font-medium text-foreground")}
        onClick={entry.onRemove}
      >
        <Picked aria-hidden className={ROW_ICON} />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{option.label}</span>
          {set ? (
            <span className="block break-words text-xs font-normal text-muted-foreground">
              {set}
            </span>
          ) : null}
        </span>
      </button>
      {filter ? <PaneFilterButton label={entry.label} filter={filter} /> : null}
      {options ? (
        <FieldOptionsButton
          label={entry.label}
          options={options}
          placement={BESIDE_ROW}
          className={ROW_BUTTON}
        >
          <Options aria-hidden />
        </FieldOptionsButton>
      ) : null}
    </div>
  );
}

function MissingRow({ entry }: { entry: PaneEntry }) {
  return (
    <div
      title={`${entry.label} is not on Published`}
      className="flex items-start rounded-[5px] border border-destructive/50 pl-2 pr-0.5 text-base text-destructive"
    >
      <span className="min-w-0 flex-1 break-words py-1">
        <code className="font-mono">{entry.label}</code>
        <span className="opacity-80"> · not on Published</span>
      </span>
      <IconButton
        type="button"
        variant="ghost"
        tooltip={`Remove ${entry.label}`}
        className={cn(ROW_BUTTON, "text-destructive")}
        onClick={entry.onRemove}
      >
        <Close aria-hidden />
      </IconButton>
    </div>
  );
}

/**
 * Where a wide editor picks what the tile shows: the dataset, then its fields.
 * Press one to add it, press it again to take it out. All that belongs to one
 * measure (its options, its filter) opens from its row, so the rest of the
 * editor is about the tile as a whole. It replaces the "From", "Show" and "by"
 * rows, which narrower editors use.
 */
export function FieldPane({
  dataset,
  sections,
}: {
  /** The dataset picker, when there is a choice. */
  dataset?: ReactNode;
  sections: readonly PaneSection[];
}) {
  const [search, setSearch] = useState("");
  const searching = Boolean(search.trim());
  const shown = sections
    .map((section) => ({
      ...section,
      groups: filterGroups(section.groups, search, section.hidden ?? new Set()),
      missing: searching ? [] : (section.missing ?? []),
    }))
    .filter((section) => section.groups.length > 0 || section.missing.length > 0);
  return (
    <aside aria-label="Fields" className="flex min-h-0 min-w-0 flex-col gap-2">
      {dataset}
      <div className="flex h-8 items-center gap-2 rounded-md border border-border px-2 text-muted-foreground">
        <Search aria-hidden className="size-3.5 shrink-0" />
        <Input
          type="search"
          aria-label="Search all fields"
          placeholder="Search fields"
          autoComplete="off"
          className="h-7 min-w-0 flex-1 border-0 bg-transparent px-0 text-base focus-visible:border-0"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
        {shown.map((section) => (
          <div
            key={section.title}
            role="group"
            aria-label={`${section.title} fields`}
            className="space-y-px"
          >
            <h3 className="px-2 pb-1 text-xs font-medium text-muted-foreground">{section.title}</h3>
            {section.missing.map((entry) => (
              <MissingRow key={entry.name} entry={entry} />
            ))}
            {section.groups.map((group) => (
              <div key={group.heading ?? ""} className="space-y-px">
                {group.heading ? (
                  <h4 className="px-2 pb-0.5 pt-1.5 text-xs text-muted-foreground">
                    {group.heading}
                  </h4>
                ) : null}
                {group.options.map((option) => {
                  const entries = section.entriesOf(option.name);
                  const { icon: Icon } = option;
                  // By place, not name: a measure given a filter is a new column in the same
                  // row, whose open filter must stay open.
                  if (entries.length)
                    return entries.map((entry, index) => (
                      <PickedRow key={`${option.name}:${index}`} option={option} entry={entry} />
                    ));
                  return (
                    <button
                      key={option.name}
                      type="button"
                      aria-label={option.label}
                      aria-pressed={false}
                      disabled={Boolean(section.disabledReason)}
                      title={section.disabledReason ?? option.description ?? option.name}
                      className={cn(
                        ROW,
                        "text-foreground disabled:text-muted-foreground disabled:hover:bg-transparent",
                      )}
                      onClick={() => section.onPick(option.name)}
                    >
                      <Icon aria-hidden className={cn(ROW_ICON, "text-muted-foreground")} />
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
            {searching ? null : section.made}
            {section.action ? (
              // A disabled button shows no hover text, so its reason sits on a wrapper.
              <span title={section.action.reason ?? undefined} className="block">
                <button
                  type="button"
                  disabled={Boolean(section.action.reason)}
                  className={cn(
                    ROW,
                    "text-muted-foreground disabled:pointer-events-none disabled:opacity-60",
                  )}
                  // The search is cleared so that what this makes is in view.
                  onClick={() => {
                    setSearch("");
                    section.action?.onSelect();
                  }}
                >
                  <Add aria-hidden className={ROW_ICON} />
                  {section.action.label}
                </button>
              </span>
            ) : null}
          </div>
        ))}
        {shown.length === 0 ? (
          <p className="px-2 text-base text-muted-foreground">
            {searching ? "No fields match." : "Pick a dataset to see its fields."}
          </p>
        ) : null}
      </div>
    </aside>
  );
}
