"use client";

import { useId, useState, type ReactNode } from "react";
import { RiArrowRightSLine as Chevron } from "@remixicon/react";
import { Button } from "../../button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../collapsible";
import { Input } from "../../input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../select";
import { cn } from "../../utils";
import { TIME_GRAINS, type TimeGrain } from "./tile-draft";

const NONE = "none";

const GRAIN_LABELS: Record<TimeGrain, string> = {
  minute: "Minute",
  hour: "Hour",
  day: "Day",
  week: "Week",
  month: "Month",
  quarter: "Quarter",
  year: "Year",
};

/** None, or a time grain to group by: one press, all choices in view. */
export function GrainPicker({
  grain,
  onGrain,
}: {
  grain: TimeGrain | null;
  onGrain: (grain: TimeGrain | null) => void;
}) {
  // A grain the editor doesn't offer (minute, hour) stays on the tile that has it.
  const grains = grain && !TIME_GRAINS.includes(grain) ? [grain, ...TIME_GRAINS] : TIME_GRAINS;
  const choices: { value: TimeGrain | null; label: string }[] = [
    { value: null, label: "None" },
    ...grains.map((value) => ({ value, label: GRAIN_LABELS[value] })),
  ];
  return (
    <div
      role="group"
      aria-label="Time grain"
      className="inline-flex max-w-full flex-wrap gap-0.5 rounded-md border border-border p-0.5"
    >
      {choices.map((choice) => {
        const on = choice.value === grain;
        return (
          <Button
            key={choice.label}
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={on}
            className={cn(
              "h-6 rounded px-2 text-base font-normal text-muted-foreground",
              on && "bg-accent-soft font-medium text-foreground",
            )}
            onClick={() => onGrain(choice.value)}
          >
            {choice.label}
          </Button>
        );
      })}
    </div>
  );
}

type Sort = { readonly field: string; readonly direction: "asc" | "desc" };

/** Sort and row limit, and the time options below, folded away until wanted; a summary says what's set. */
export function MoreOptions({
  sortFields,
  sort,
  onSort,
  limit,
  limitError,
  onLimit,
  summaries = [],
  children,
}: {
  /** The picked fields, which a tile may sort by; none for a chart that orders itself. */
  sortFields: readonly { readonly name: string; readonly label: string }[] | null;
  sort: Sort | null;
  onSort: (sort: Sort | null) => void;
  /** The row limit as typed; null where one would cut nothing the chart lists. */
  limit: string | null;
  limitError: string | null;
  onLimit: (text: string) => void;
  /** What the options below say is set, e.g. "Europe/Madrid", for the folded summary. */
  summaries?: readonly string[];
  /** More options below sort and limit: the time options with a grain. */
  children?: ReactNode;
}) {
  const id = useId();
  const rows = limit?.trim();
  const [open, setOpen] = useState(Boolean((sortFields && sort) || rows || summaries.length));
  const sortLabel = sortFields?.find((field) => field.name === sort?.field)?.label;
  const summary = [
    sortLabel ? `Sorted by ${sortLabel} ${sort?.direction === "asc" ? "↑" : "↓"}` : null,
    rows && !limitError ? `${rows} rows` : null,
    ...summaries,
  ]
    .filter(Boolean)
    .join(" · ");
  if (!sortFields && limit === null && !children) return null;
  return (
    <Collapsible open={open || Boolean(limitError)} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="group -ml-2 h-7 gap-1 px-2 text-base font-normal text-muted-foreground [&_svg]:size-3.5"
        >
          <Chevron aria-hidden className="transition-transform group-data-[state=open]:rotate-90" />
          More options
          {summary && !open ? <span className="text-foreground/70">· {summary}</span> : null}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-2 text-base">
          {sortFields ? (
            <div className="flex items-center gap-1.5">
              <label htmlFor={`${id}-sort`} className="text-muted-foreground">
                Sort by
              </label>
              <Select
                value={sort?.field ?? NONE}
                disabled={sortFields.length === 0}
                onValueChange={(value) =>
                  onSort(
                    value === NONE ? null : { field: value, direction: sort?.direction ?? "desc" },
                  )
                }
              >
                {/* A disabled trigger shows no hover text, so its reason sits on a wrapper. */}
                <span
                  title={sortFields.length === 0 ? "Pick a measure or a group first." : undefined}
                  className="inline-flex"
                >
                  <SelectTrigger
                    id={`${id}-sort`}
                    className="h-7 w-auto min-w-28 gap-1.5 px-2 text-base disabled:pointer-events-none"
                  >
                    <SelectValue />
                  </SelectTrigger>
                </span>
                <SelectContent>
                  <SelectItem value={NONE} className="text-base">
                    Default order
                  </SelectItem>
                  {sortFields.map((field) => (
                    <SelectItem key={field.name} value={field.name} className="text-base">
                      {field.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={sort?.direction ?? "desc"}
                disabled={!sort}
                onValueChange={(value) =>
                  sort && onSort({ field: sort.field, direction: value as "asc" | "desc" })
                }
              >
                <span title={sort ? undefined : "Pick a sort first."} className="inline-flex">
                  <SelectTrigger
                    aria-label="Direction"
                    className="h-7 w-auto gap-1.5 px-2 text-base disabled:pointer-events-none"
                  >
                    <SelectValue />
                  </SelectTrigger>
                </span>
                <SelectContent>
                  <SelectItem value="desc" className="text-base">
                    Descending
                  </SelectItem>
                  <SelectItem value="asc" className="text-base">
                    Ascending
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {limit === null ? null : (
            <div className="flex items-center gap-1.5">
              <label htmlFor={`${id}-limit`} className="text-muted-foreground">
                Row limit
              </label>
              <Input
                id={`${id}-limit`}
                inputMode="numeric"
                placeholder="None"
                className="h-7 w-20 px-2 text-base"
                value={limit}
                aria-invalid={limitError ? true : undefined}
                aria-describedby={limitError ? `${id}-limit-error` : undefined}
                onChange={(event) => onLimit(event.target.value)}
              />
            </div>
          )}
        </div>
        {limitError ? (
          <p id={`${id}-limit-error`} className="pt-1 text-xs text-destructive">
            {limitError}
          </p>
        ) : null}
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}
