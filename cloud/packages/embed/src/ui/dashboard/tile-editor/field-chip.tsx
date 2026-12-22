"use client";

import { useState, type ReactNode } from "react";
import { RiCloseLine as Close, RiFilter3Line as FilterIcon } from "@remixicon/react";
import { IconButton } from "../../button";
import { Popover, PopoverContent, PopoverTrigger } from "../../popover";
import { cn } from "../../utils";

/**
 * A picked field: its label and × to remove it, and for a measure a filter
 * button that gives it its own condition. A field Published lacks is
 * red, named by its raw name, and can only be removed.
 */
export function FieldChip({
  label,
  title,
  missing,
  onFilter,
  filterBlocked,
  options,
  onRemove,
}: {
  label: string;
  /** The raw field name, as a tooltip. */
  title?: string;
  missing?: boolean;
  /** Filters this field on its own; absent where that isn't offered. */
  onFilter?: () => void;
  /** Why this field can't take its own filter: the filter button shows greyed, saying so. */
  filterBlocked?: string | null;
  /**
   * A measure's own options: its label opens them, and what's set
   * follows its name, e.g. "Revenue · running total". `footer` gets a way to
   * close them, for an action that hands off elsewhere.
   */
  options?: {
    readonly content: ReactNode;
    readonly summary?: string | null;
    readonly footer?: (close: () => void) => ReactNode;
  };
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const text = (
    <>
      {label}
      {options?.summary ? (
        <span className="text-muted-foreground"> · {options.summary}</span>
      ) : null}
    </>
  );
  return (
    <span
      title={missing ? `${label} is not on Published` : title}
      className={cn(
        "inline-flex h-7 max-w-full items-center gap-0.5 rounded-md border pl-2 pr-0.5 text-base",
        missing
          ? "border-destructive/50 text-destructive"
          : "border-border bg-card text-foreground",
      )}
    >
      {missing ? (
        <span className="truncate">
          <code className="font-mono">{label}</code>
          <span className="opacity-80"> · not on Published</span>
        </span>
      ) : options ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={`Options for ${label}`}
              className="truncate rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {text}
            </button>
          </PopoverTrigger>
          <PopoverContent
            align="start"
            aria-label={`Options for ${label}`}
            className="w-[min(26rem,calc(100vw-2rem))] rounded-lg p-3"
          >
            {options.content}
            {options.footer?.(() => setOpen(false))}
          </PopoverContent>
        </Popover>
      ) : (
        <span className="truncate">{label}</span>
      )}
      {onFilter && !missing ? (
        <IconButton
          type="button"
          variant="ghost"
          tooltip={filterBlocked ?? `Filter ${label}`}
          aria-label={`Filter ${label}`}
          disabled={Boolean(filterBlocked)}
          className="size-6 shrink-0 text-muted-foreground [&_svg]:size-3.5"
          onClick={onFilter}
        >
          <FilterIcon aria-hidden />
        </IconButton>
      ) : null}
      <IconButton
        type="button"
        variant="ghost"
        tooltip={`Remove ${label}`}
        className={cn(
          "size-6 shrink-0 [&_svg]:size-3.5",
          missing ? "text-destructive" : "text-muted-foreground",
        )}
        onClick={onRemove}
      >
        <Close aria-hidden />
      </IconButton>
    </span>
  );
}

/** One line of the query sentence: a small muted word, then its controls. */
export function SentenceRow({
  word,
  label,
  children,
}: {
  word: string;
  /** What the row sets, e.g. "Measures", as the group's accessible name. */
  label: string;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="grid grid-cols-[2.75rem_minmax(0,1fr)] items-start gap-2"
    >
      <span aria-hidden className="pt-1.5 text-base text-muted-foreground">
        {word}
      </span>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}
