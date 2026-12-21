"use client";

import { useId, useRef, useState, type KeyboardEvent } from "react";
import { RiAddLine as Add, RiSearchLine as Search } from "@remixicon/react";
import { Button } from "../../button";
import { Input } from "../../input";
import { Popover, PopoverContent, PopoverTrigger } from "../../popover";
import { cn } from "../../utils";
import { filterGroups, type FieldGroup, type FieldOption } from "./field-options";

function OptionRow({
  id,
  option,
  active,
  onHover,
  onPick,
}: {
  id: string;
  option: FieldOption;
  active: boolean;
  onHover: () => void;
  onPick: () => void;
}) {
  const { icon: Icon } = option;
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      title={option.name}
      className={cn(
        "flex cursor-pointer items-start gap-2.5 rounded-[5px] px-2 py-1.5",
        active && "bg-accent-soft",
      )}
      // Focus stays in the search, so typing keeps filtering.
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={onHover}
      onClick={onPick}
    >
      <span title={option.kind} className="mt-0.5 shrink-0 text-muted-foreground">
        <Icon aria-hidden className="size-3.5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base text-foreground">{option.label}</span>
        {option.description ? (
          <span className="block truncate text-base text-muted-foreground">
            {option.description}
          </span>
        ) : null}
      </span>
    </div>
  );
}

/**
 * "+ Measure" / "+ Group": a searchable list of the catalog's fields, with
 * ↑ ↓ to move, ↵ to pick and typing to filter on label, name and description.
 * Picked fields are left out; picking one closes the list.
 */
export function FieldAdder({
  noun,
  groups,
  hidden,
  disabledReason,
  onPick,
  actions = [],
}: {
  /** "Measure" or "Group", the trigger's text. */
  noun: string;
  groups: readonly FieldGroup[];
  /** Fields not to offer: those picked already, or a timestamp under a grain. */
  hidden: ReadonlySet<string>;
  /** Why nothing more can be added, e.g. the tile has the most fields it may. */
  disabledReason?: string | null;
  onPick: (name: string) => void;
  /** Things made from fields rather than picked, after the list: "Ratio of two measures". */
  actions?: readonly {
    readonly label: string;
    /** Why it can't be made now: it shows greyed, saying so on hover. */
    readonly reason?: string | null;
    readonly onSelect: () => void;
  }[];
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const acted = useRef(false);
  const [search, setSearch] = useState("");
  const [active, setActive] = useState(0);
  const shown = filterGroups(groups, search, hidden);
  const flat = shown.flatMap((group) => group.options);
  const current = Math.min(active, flat.length - 1);
  const optionId = (index: number) => `${id}-option-${index}`;
  const lower = noun.toLowerCase();

  const pick = (name: string) => {
    onPick(name);
    setOpen(false);
  };
  const move = (index: number) => {
    setActive(index);
    document.getElementById(optionId(index))?.scrollIntoView?.({ block: "nearest" });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!flat.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      move((current + step + flat.length) % flat.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const option = flat[current];
      if (option) pick(option.name);
    }
  };

  // Each group's first option's place in the flat list ↑ and ↓ move through.
  const starts = shown.map((_, at) =>
    shown.slice(0, at).reduce((sum, group) => sum + group.options.length, 0),
  );
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setSearch("");
          setActive(0);
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={`Add ${lower}`}
          disabled={Boolean(disabledReason)}
          title={disabledReason ?? undefined}
          className="h-7 gap-1 px-2 text-base font-normal text-muted-foreground [&_svg]:size-3.5"
        >
          <Add aria-hidden />
          {noun}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={`Add ${lower}`}
        className="w-[min(18rem,calc(100vw-2rem))] overflow-hidden rounded-lg p-0"
        onCloseAutoFocus={(event) => {
          // An action's own options open next; focus coming back here would close them.
          if (acted.current) event.preventDefault();
          acted.current = false;
        }}
      >
        <div className="flex h-9 items-center gap-2 border-b border-border px-3 text-muted-foreground">
          <Search aria-hidden className="size-3.5 shrink-0" />
          <Input
            role="combobox"
            aria-label={`Search ${lower} fields`}
            aria-expanded
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={current >= 0 ? optionId(current) : undefined}
            autoComplete="off"
            placeholder="Search…"
            className="h-8 min-w-0 flex-1 border-0 bg-transparent px-0 text-base focus-visible:border-0"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
        <div
          id={`${id}-list`}
          role="listbox"
          aria-label={`${noun} fields`}
          className="max-h-72 overflow-y-auto p-1.5"
        >
          {shown.map((group, groupAt) => (
            <div
              key={group.heading ?? ""}
              role="group"
              aria-label={group.heading ?? noun}
              className="[&+&]:mt-1"
            >
              {group.heading ? (
                <div
                  aria-hidden
                  className="px-2 pb-1 pt-1.5 text-xs font-medium text-muted-foreground"
                >
                  {group.heading}
                </div>
              ) : null}
              {group.options.map((option, optionAt) => {
                const at = starts[groupAt]! + optionAt;
                return (
                  <OptionRow
                    key={option.name}
                    id={optionId(at)}
                    option={option}
                    active={at === current}
                    onHover={() => setActive(at)}
                    onPick={() => pick(option.name)}
                  />
                );
              })}
            </div>
          ))}
          {flat.length === 0 ? (
            <p className="px-2 py-2 text-base text-muted-foreground">
              {search.trim() ? "No fields match." : "Every field is picked."}
            </p>
          ) : null}
        </div>
        {actions.length ? (
          <div className="border-t border-border p-1.5">
            {actions.map((action) => {
              const button = (
                <button
                  key={action.label}
                  type="button"
                  disabled={Boolean(action.reason)}
                  className="block w-full rounded-[5px] px-2 py-1.5 text-left text-base text-foreground outline-none hover:bg-accent-soft focus-visible:bg-accent-soft disabled:pointer-events-none disabled:text-muted-foreground"
                  onClick={() => {
                    acted.current = true;
                    setOpen(false);
                    action.onSelect();
                  }}
                >
                  {action.label}
                </button>
              );
              // A disabled button shows no hover text, so its reason sits on a wrapper.
              return action.reason ? (
                <span key={action.label} title={action.reason} className="block">
                  {button}
                </span>
              ) : (
                button
              );
            })}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
