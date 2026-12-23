"use client";

import { useId, useState } from "react";
import { RiAddLine as Plus, RiArrowDownSLine as Chevron } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type MultiSelectOption = {
  readonly value: string;
  /** Shown instead of the value, e.g. a customer's name. */
  readonly label?: string;
  /** A line under it, e.g. what a scope allows. */
  readonly description?: string;
};

/** From this many options, the list offers a search. */
const SEARCH_FROM = 7;

/**
 * A dropdown of options to tick, for choosing several values from a known
 * list (roles, scopes, customers). With `canAdd`, a value typed in the search
 * that isn't listed can be added too, e.g. one a release hasn't published yet.
 */
export function MultiSelect({
  id,
  ariaLabel,
  options,
  value,
  onChange,
  placeholder = "None",
  disabled = false,
  canAdd,
  searchPlaceholder = "Search",
  className,
}: {
  id?: string;
  ariaLabel: string;
  options: readonly MultiSelectOption[];
  value: readonly string[];
  onChange: (next: readonly string[]) => void;
  /** Shown when nothing is chosen. */
  placeholder?: string;
  disabled?: boolean;
  /** Whether a typed value may be added; absent, only listed values can be chosen. */
  canAdd?: (text: string) => boolean;
  searchPlaceholder?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const listId = useId();
  // Chosen values that aren't offered (added by hand, or saved before) stay listed, to untick.
  const all: readonly MultiSelectOption[] = [
    ...options,
    ...value
      .filter((chosen) => !options.some((option) => option.value === chosen))
      .map((chosen) => ({ value: chosen })),
  ];
  const labelOf = (chosen: string) =>
    all.find((option) => option.value === chosen)?.label ?? chosen;
  const term = search.trim().toLowerCase();
  const shown = all.filter(
    (option) =>
      !term ||
      option.value.toLowerCase().includes(term) ||
      (option.label ?? "").toLowerCase().includes(term),
  );
  const typed = search.trim();
  const addable =
    canAdd !== undefined &&
    typed !== "" &&
    !all.some((option) => option.value === typed) &&
    canAdd(typed);
  const searchable = canAdd !== undefined || all.length >= SEARCH_FROM;

  const toggle = (option: string) =>
    onChange(value.includes(option) ? value.filter((item) => item !== option) : [...value, option]);
  const add = () => {
    if (!addable) return;
    onChange([...value, typed]);
    setSearch("");
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          aria-label={ariaLabel}
          aria-haspopup="dialog"
          aria-controls={open ? listId : undefined}
          className={cn(
            "h-auto min-h-9 w-full justify-between gap-2 px-3 py-1.5 font-normal",
            className,
          )}
        >
          <span
            className={cn("min-w-0 truncate text-left", !value.length && "text-muted-foreground")}
          >
            {value.length ? value.map(labelOf).join(", ") : placeholder}
          </span>
          <Chevron aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        id={listId}
        align="start"
        aria-label={ariaLabel}
        className="w-[var(--radix-popover-trigger-width)] min-w-56 p-1.5"
      >
        {searchable ? (
          <Input
            aria-label={searchPlaceholder}
            placeholder={canAdd ? `${searchPlaceholder}, or type to add` : searchPlaceholder}
            value={search}
            className="mb-1 h-8"
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                add();
              }
            }}
          />
        ) : null}
        <ul className="max-h-60 overflow-y-auto">
          {shown.map((option) => {
            const optionId = `${listId}-${option.value}`;
            return (
              <li key={option.value}>
                <label
                  htmlFor={optionId}
                  className="flex cursor-pointer items-start gap-2.5 rounded-md px-2 py-1.5 text-base hover:bg-accent-soft"
                >
                  <Checkbox
                    id={optionId}
                    checked={value.includes(option.value)}
                    onChange={() => toggle(option.value)}
                    className="mt-0.5"
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-foreground">
                      {option.label ?? <span className="font-mono">{option.value}</span>}
                    </span>
                    {option.label && option.label !== option.value ? (
                      <span className="block truncate font-mono text-sm text-text-dim">
                        {option.value}
                      </span>
                    ) : null}
                    {option.description ? (
                      <span className="block text-sm text-muted-foreground">
                        {option.description}
                      </span>
                    ) : null}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        {addable ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start gap-2"
            onClick={add}
          >
            <Plus aria-hidden />
            Add <span className="font-mono">{typed}</span>
          </Button>
        ) : null}
        {!shown.length && !addable ? (
          <p className="px-2 py-1.5 text-base text-muted-foreground">
            {term ? "Nothing matches." : "Nothing to choose yet."}
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
