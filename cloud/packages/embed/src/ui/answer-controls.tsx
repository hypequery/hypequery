"use client";
import { useState, type ReactNode } from "react";
import {
  RiAddLine as Add,
  RiArrowDownSLine as Chevron,
  RiCheckLine as Check,
  RiCloseLine as Remove,
  RiLockLine as Lock,
} from "@remixicon/react";
import type {
  CatalogDataset,
  DatasetQuery,
  FilterOperator,
  QueryFilter,
  Scalar,
} from "../protocol";
import { Button, IconButton } from "./button";
import { describeFilter } from "./describe-query";
import { Input } from "./input";
import { MenuItem } from "./menu-item";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import {
  DATE_PRESETS,
  chipFilters,
  comparison,
  describeDateRange,
  fieldLabel,
  filtersOf,
  rangeOf,
  timeFilterOf,
  withComparisons,
  withMeasureToggled,
  withRange,
} from "./query-edit";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select";
import { cn } from "./utils";

type Grain = NonNullable<DatasetQuery["by"]>;
const GRAINS: readonly Grain[] = ["day", "week", "month", "quarter", "year"];
const LIMITS = [10, 25, 100, 1000] as const;

type Option = { readonly value: string; readonly label: string };

/** A compact control: a labelled chip that opens a list of options. */
export function Picker({
  label,
  value,
  options,
  selected,
  onSelect,
  multiple = false,
  children,
}: {
  label: string;
  /** What the chip reads, e.g. "Revenue, Orders". */
  value: string;
  options: readonly Option[];
  selected: readonly string[];
  onSelect: (value: string) => void;
  multiple?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`${label}: ${value}`}
          className="h-7 max-w-full gap-1 border-border px-2 font-normal [&_svg]:size-3.5"
        >
          <span className="text-muted-foreground">{label}</span>
          <span className="truncate font-medium">{value}</span>
          <Chevron aria-hidden className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-72 w-56 overflow-y-auto rounded-lg p-1">
        <ul role="listbox" aria-label={label} aria-multiselectable={multiple || undefined}>
          {options.map((option) => {
            const on = selected.includes(option.value);
            return (
              <li key={option.value}>
                <MenuItem
                  role="option"
                  aria-selected={on}
                  className="[&_svg]:text-foreground"
                  onClick={() => {
                    onSelect(option.value);
                    if (!multiple) setOpen(false);
                  }}
                >
                  <span className="flex-1 truncate">{option.label}</span>
                  {on ? <Check aria-hidden /> : null}
                </MenuItem>
              </li>
            );
          })}
        </ul>
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** Parses what the person typed for a filter: numbers for number fields, a list for `in`. */
function parseValue(text: string, type: string, list: boolean): Scalar | readonly Scalar[] | null {
  const parts = (list ? text.split(",") : [text]).map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return null;
  const numeric = /int|float|decimal|number|double/i.test(type);
  const values = parts.map((part) =>
    numeric && Number.isFinite(Number(part)) ? Number(part) : part,
  );
  if (numeric && values.some((value) => typeof value !== "number")) return null;
  return list ? values : values[0]!;
}

const OPERATOR_LABELS: Partial<Record<FilterOperator, string>> = {
  eq: "is",
  neq: "is not",
  in: "is one of",
  notIn: "is not one of",
  gt: "more than",
  gte: "at least",
  lt: "less than",
  lte: "at most",
  like: "matches",
};

/** Adds a filter: pick a declared filter, an operator it allows, and a value. */
export function AddFilter({
  dataset,
  exclude,
  onAdd,
}: {
  dataset: CatalogDataset;
  exclude: string | undefined;
  onAdd: (filter: QueryFilter) => void;
}) {
  const filters = dataset.filters.filter((filter) => filter.name !== exclude);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(filters[0]?.name ?? "");
  const chosen = filters.find((filter) => filter.name === name) ?? filters[0];
  const operators = (chosen?.operators ?? []).filter((operator) => OPERATOR_LABELS[operator]);
  const [operator, setOperator] = useState<FilterOperator | "">("");
  const op = operators.includes(operator as FilterOperator)
    ? (operator as FilterOperator)
    : operators[0];
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState(false);
  if (!filters.length) return null;
  const add = () => {
    if (!chosen || !op) return;
    const value = parseValue(text, chosen.type, op === "in" || op === "notIn");
    if (value === null) return setInvalid(true);
    onAdd(comparison(chosen.name, op, value));
    setText("");
    setInvalid(false);
    setOpen(false);
  };
  const field = "h-7 px-2 text-base";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 gap-1 border-dashed bg-transparent px-2 font-normal text-muted-foreground hover:text-foreground [&_svg]:size-3.5"
        >
          <Add aria-hidden />
          Filter
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 rounded-lg p-2.5">
        <form
          className="space-y-2 text-base"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <div className="space-y-1">
            <span className="text-muted-foreground">Field</span>
            <Select value={chosen?.name ?? ""} onValueChange={setName}>
              <SelectTrigger aria-label="Filter field" className={field}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {filters.map((filter) => (
                  <SelectItem key={filter.name} value={filter.name}>
                    {filter.label ?? filter.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <span className="text-muted-foreground">Condition</span>
            <Select
              value={op ?? ""}
              onValueChange={(value) => setOperator(value as FilterOperator)}
            >
              <SelectTrigger aria-label="Filter condition" className={field}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {operators.map((operator) => (
                  <SelectItem key={operator} value={operator}>
                    {OPERATOR_LABELS[operator]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <label className="block space-y-1">
            <span className="text-muted-foreground">
              {op === "in" || op === "notIn" ? "Values, separated by commas" : "Value"}
            </span>
            <Input
              aria-label="Filter value"
              aria-invalid={invalid || undefined}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setInvalid(false);
              }}
              className={cn(field, invalid && "border-destructive")}
            />
          </label>
          <div className="flex justify-end">
            <Button type="submit" size="sm" className="h-7 px-2.5">
              Add filter
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The card's inline controls (decision 0015 §5): measures, split by,
 * time grain and range, filters, sort and limit. They offer only the fields
 * in the end user's catalog; every change is a new query run directly, with
 * no model call. `locked` filters (e.g. the page's context) show a lock and
 * can't be removed.
 */
export function AnswerControls({
  dataset,
  query,
  onChange,
  locked = [],
  range: offerRange = true,
}: {
  readonly dataset: CatalogDataset;
  readonly query: DatasetQuery;
  readonly onChange: (query: DatasetQuery) => void;
  readonly locked?: readonly string[];
  /** Off when something else sets the range, e.g. an analysis tile under the analysis's range. */
  readonly range?: boolean;
}) {
  const label = (name: string) => fieldLabel(dataset, name);
  const measures = query.measures ?? [];
  const dimensions = query.dimensions ?? [];
  const groupable = dataset.dimensions.filter((field) => field.groupable && !field.time);
  const timeFilter = timeFilterOf(dataset);
  const range = rangeOf(query, timeFilter);
  const chips = chipFilters(query, timeFilter);
  const order = query.orderBy?.[0];
  const set = (patch: Partial<DatasetQuery>) => {
    const next: Record<string, unknown> = { ...query, ...patch };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    onChange(next as DatasetQuery);
  };

  const toggleMeasure = (name: string) => {
    // An answer always measures something; a removed measure's having conditions go with it.
    const next = withMeasureToggled(query, name);
    if (next) onChange(next);
  };
  const sortable = [...measures, ...dimensions];

  return (
    <div
      role="group"
      aria-label="Adjust this answer"
      className="flex flex-wrap items-center gap-1.5 border-b border-border/60 px-3.5 py-2"
    >
      <Picker
        label="Measure"
        value={measures.map(label).join(", ") || "None"}
        options={dataset.measures.map((field) => ({ value: field.name, label: label(field.name) }))}
        selected={measures}
        onSelect={toggleMeasure}
        multiple
      />
      {groupable.length ? (
        <Picker
          label="Split by"
          value={dimensions.length ? dimensions.map(label).join(", ") : "Nothing"}
          options={[
            { value: "", label: "Nothing" },
            ...groupable.map((field) => ({ value: field.name, label: label(field.name) })),
          ]}
          selected={dimensions.length ? dimensions : [""]}
          onSelect={(name) => {
            const kept = query.orderBy?.filter(
              (entry) => measures.includes(entry.field) || entry.field === name,
            );
            set({
              dimensions: name ? [name] : undefined,
              orderBy: kept?.length ? kept : undefined,
            });
          }}
        />
      ) : null}
      {dataset.timeDimension ? (
        <Picker
          label="Over time"
          value={query.by ? query.by[0]!.toUpperCase() + query.by.slice(1) : "No"}
          options={[
            { value: "", label: "No" },
            ...GRAINS.map((grain) => ({
              value: grain,
              label: grain[0]!.toUpperCase() + grain.slice(1),
            })),
          ]}
          selected={[query.by ?? ""]}
          onSelect={(grain) => set({ by: (grain || undefined) as Grain | undefined })}
        />
      ) : null}
      {timeFilter && offerRange ? (
        <Picker
          label="Range"
          value={
            range
              ? (DATE_PRESETS.find((option) => {
                  const resolved = withRange({}, timeFilter, { preset: option.preset });
                  return JSON.stringify(rangeOf(resolved, timeFilter)) === JSON.stringify(range);
                })?.label ?? describeDateRange(range))
              : "All time"
          }
          options={[
            { value: "", label: "All time" },
            ...DATE_PRESETS.map((option) => ({ value: option.preset, label: option.label })),
          ]}
          selected={[]}
          onSelect={(preset) =>
            onChange(
              withRange(
                query,
                timeFilter,
                preset ? { preset: preset as (typeof DATE_PRESETS)[number]["preset"] } : null,
              ),
            )
          }
        />
      ) : null}
      {sortable.length ? (
        <Picker
          label="Sort"
          value={
            order ? `${label(order.field)} ${order.direction === "asc" ? "↑" : "↓"}` : "Default"
          }
          options={[
            { value: "", label: "Default" },
            ...sortable.flatMap((field) => [
              { value: `${field}:desc`, label: `${label(field)}, highest first` },
              { value: `${field}:asc`, label: `${label(field)}, lowest first` },
            ]),
          ]}
          selected={[order ? `${order.field}:${order.direction}` : ""]}
          onSelect={(value) => {
            const [field, direction] = value.split(":") as [string, "asc" | "desc"];
            set({ orderBy: field ? [{ field, direction }] : undefined });
          }}
        />
      ) : null}
      <Picker
        label="Show"
        value={query.limit ? `Top ${query.limit}` : "All"}
        options={[
          { value: "", label: "All" },
          ...LIMITS.map((limit) => ({ value: String(limit), label: `Top ${limit}` })),
        ]}
        selected={[query.limit ? String(query.limit) : ""]}
        onSelect={(value) => set({ limit: value ? Number(value) : undefined })}
      />
      {chips.map((filter, index) => {
        const isLocked = locked.includes(filter.left.name);
        const text = describeFilter(filter, label);
        return (
          <span
            key={`${filter.left.name}-${index}`}
            className="inline-flex h-7 items-center gap-1 rounded-md bg-accent-soft px-2 text-base [&_svg]:size-3.5"
          >
            {isLocked ? <Lock aria-label="Locked" className="text-muted-foreground" /> : null}
            <span className="max-w-48 truncate">{text}</span>
            {isLocked ? null : (
              <IconButton
                type="button"
                variant="ghost"
                tooltip={`Remove filter: ${text}`}
                className="-mr-1 size-5 rounded text-muted-foreground hover:bg-transparent hover:text-foreground [&_svg]:size-3.5"
                onClick={() => {
                  // Groups and relative ranges aren't chips: they stay.
                  const remaining = filtersOf(query).filter((other) => other !== filter);
                  onChange(withComparisons(query, remaining));
                }}
              >
                <Remove aria-hidden />
              </IconButton>
            )}
          </span>
        );
      })}
      <AddFilter
        dataset={dataset}
        exclude={timeFilter?.name}
        onAdd={(filter) => onChange(withComparisons(query, [...filtersOf(query), filter]))}
      />
    </div>
  );
}
