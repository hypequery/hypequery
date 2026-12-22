"use client";

import { useId, useState, type ReactNode } from "react";
import { RiInformationLine as Info } from "@remixicon/react";
import { Button } from "../../button";
import { Checkbox } from "../../checkbox";
import { Input } from "../../input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../../tooltip";
import { cn } from "../../utils";

/**
 * The small controls the tile editor's Display and Data options are made of:
 *a labelled row, a segmented choice, a select, a checkbox and text
 * and number fields that commit as they are typed.
 */

export function OptionSection({
  title,
  info,
  children,
}: {
  title: string;
  /** What the section means, behind an info icon beside its title. */
  info?: string;
  children: ReactNode;
}) {
  return (
    // The rule sits on a wrapper: on the fieldset itself, the legend would cut through it.
    <div className="min-w-0 border-t border-border pt-3 first:border-t-0 first:pt-0">
      <fieldset className="min-w-0 space-y-2">
        <legend className="mb-2 flex items-center gap-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {title}
          {info ? (
            <TooltipProvider delayDuration={150}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={`About ${title.toLowerCase()}`}
                    className="inline-flex size-4 items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Info aria-hidden className="size-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent className="max-w-64 text-base font-normal tracking-normal normal-case">
                  {info}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          ) : null}
        </legend>
        {children}
      </fieldset>
    </div>
  );
}

export function OptionRow({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-base">
      {label ? (
        <label htmlFor={htmlFor} className="w-24 shrink-0 text-muted-foreground">
          {label}
        </label>
      ) : (
        // A row continuing the one above: its controls line up under that row's.
        <span aria-hidden className="w-24 shrink-0" />
      )}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

/** One of a few choices, all in view; `null` is the automatic choice when offered. */
export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T | undefined;
  options: readonly {
    readonly value: T | undefined;
    readonly label: string;
    /** Why this option can't be picked now: it shows greyed, saying so on hover. */
    readonly reason?: string | null;
  }[];
  onChange: (value: T | undefined) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex max-w-full flex-wrap gap-0.5 rounded-md border border-border p-0.5"
    >
      {options.map((option) => {
        const on = option.value === value;
        const button = (
          <Button
            key={option.label}
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={on}
            disabled={Boolean(option.reason)}
            className={cn(
              "h-6 rounded px-2 text-base font-normal text-muted-foreground",
              on && "bg-accent-soft font-medium text-foreground",
            )}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </Button>
        );
        // A disabled button takes no pointer events, so its reason sits on a wrapper.
        return option.reason ? (
          <span key={option.label} title={option.reason} className="inline-flex">
            {button}
          </span>
        ) : (
          button
        );
      })}
    </div>
  );
}

const AUTO = "__auto";

export function SelectOption<T extends string>({
  label,
  value,
  options,
  onChange,
  autoLabel = "Automatic",
  reason,
}: {
  label: string;
  value: T | undefined;
  options: readonly { readonly value: T; readonly label: string }[];
  onChange: (value: T | undefined) => void;
  /** The unset choice's name; null offers none. */
  autoLabel?: string | null;
  /** Why it can't be changed now: it shows greyed, saying so on hover. */
  reason?: string | null;
}) {
  const trigger = (
    <SelectTrigger
      aria-label={label}
      disabled={Boolean(reason)}
      className="h-7 w-auto min-w-28 gap-1.5 px-2 text-base disabled:pointer-events-none"
    >
      <SelectValue />
    </SelectTrigger>
  );
  return (
    <Select
      value={value ?? AUTO}
      onValueChange={(next) => onChange(next === AUTO ? undefined : (next as T))}
    >
      {reason ? (
        <span title={reason} className="inline-flex">
          {trigger}
        </span>
      ) : (
        trigger
      )}
      <SelectContent>
        {autoLabel !== null ? (
          <SelectItem value={AUTO} className="text-base">
            {autoLabel}
          </SelectItem>
        ) : null}
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} className="text-base">
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function CheckOption({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <span className="inline-flex items-center gap-1.5 text-base">
      <Checkbox id={id} checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <label htmlFor={id}>{label}</label>
    </span>
  );
}

/** Text that commits as it is typed; empty commits `undefined`. */
export function TextOption({
  label,
  value,
  placeholder,
  maxLength = 60,
  onChange,
  className,
}: {
  label: string;
  value: string | undefined;
  placeholder?: string;
  maxLength?: number;
  onChange: (value: string | undefined) => void;
  className?: string;
}) {
  return (
    <Input
      aria-label={label}
      className={cn("h-7 w-40 px-2 text-base", className)}
      maxLength={maxLength}
      placeholder={placeholder}
      value={value ?? ""}
      onChange={(event) => onChange(event.target.value.trim() ? event.target.value : undefined)}
    />
  );
}

/** A number that commits once it reads as one; empty commits `undefined`. */
export function NumberOption({
  label,
  value,
  placeholder = "Auto",
  min,
  max,
  integer = false,
  onChange,
}: {
  label: string;
  value: number | undefined;
  placeholder?: string;
  min?: number;
  max?: number;
  integer?: boolean;
  onChange: (value: number | undefined) => void;
}) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (Number(text) !== value) setText(value === undefined ? "" : String(value));
  }
  const parsed = text.trim() === "" ? undefined : Number(text);
  const invalid =
    parsed !== undefined &&
    (!Number.isFinite(parsed) ||
      (integer && !Number.isInteger(parsed)) ||
      (min !== undefined && parsed < min) ||
      (max !== undefined && parsed > max));
  return (
    <Input
      aria-label={label}
      inputMode="decimal"
      className="h-7 w-20 px-2 text-base"
      placeholder={placeholder}
      value={text}
      aria-invalid={invalid || undefined}
      onChange={(event) => {
        setText(event.target.value);
        const next = event.target.value.trim() === "" ? undefined : Number(event.target.value);
        const ok =
          next === undefined ||
          (Number.isFinite(next) &&
            (!integer || Number.isInteger(next)) &&
            (min === undefined || next >= min) &&
            (max === undefined || next <= max));
        if (ok) onChange(next);
      }}
    />
  );
}

/** A colour swatch that opens the system picker; "Auto" clears it. */
export function ColorOption({
  label,
  value,
  fallback,
  onChange,
}: {
  label: string;
  value: string | undefined;
  /** What the series draws with when nothing is pinned, e.g. `var(--chart-1)`. */
  fallback: string;
  onChange: (value: string | undefined) => void;
}) {
  return (
    <span className="inline-flex items-center gap-1">
      <label
        className="relative inline-flex size-6 cursor-pointer overflow-hidden rounded border border-border"
        style={{ background: value ?? fallback }}
        title={value ?? "Automatic"}
      >
        <Input
          type="color"
          aria-label={label}
          className="absolute inset-0 h-full cursor-pointer border-0 p-0 opacity-0"
          value={value ?? "#2a78d6"}
          onChange={(event) => onChange(event.target.value.toLowerCase())}
        />
      </label>
      {value ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 px-1.5 text-xs text-muted-foreground"
          onClick={() => onChange(undefined)}
        >
          Auto
        </Button>
      ) : null}
    </span>
  );
}

/** An object without its undefined keys, so options left on "Auto" aren't stored. */
export function compact<T extends object>(value: T): T | undefined {
  const entries = Object.entries(value).filter(([, item]) => {
    if (item === undefined) return false;
    if (item && typeof item === "object" && !Array.isArray(item))
      return Object.keys(item).length > 0;
    return true;
  });
  return entries.length ? (Object.fromEntries(entries) as T) : undefined;
}

/** A record without its unset entries; undefined when none are left. */
export function entries<V>(
  value: Readonly<Record<string, V | undefined>>,
): Record<string, V> | undefined {
  const kept = Object.entries(value).filter(
    (entry): entry is [string, V] => entry[1] !== undefined,
  );
  return kept.length ? Object.fromEntries(kept) : undefined;
}
