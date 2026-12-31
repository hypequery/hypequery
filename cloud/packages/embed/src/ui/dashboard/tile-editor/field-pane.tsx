"use client";

import { useState } from "react";
import { RiCheckLine as Picked, RiSearchLine as Search } from "@remixicon/react";
import { Input } from "../../input";
import { cn } from "../../utils";
import { filterGroups, type FieldGroup } from "./field-options";

/** One kind of field the pane lists: what is picked, and what picking another does. */
export type PaneSection = {
  /** "Measures" or "Group by", its heading. */
  readonly title: string;
  readonly groups: readonly FieldGroup[];
  readonly picked: ReadonlySet<string>;
  /** Fields not to offer, e.g. a timestamp under a grain. */
  readonly hidden?: ReadonlySet<string>;
  /** Why nothing more can be picked; picked fields can still be removed. */
  readonly disabledReason?: string | null;
  readonly onToggle: (name: string) => void;
};

/**
 * The dataset's fields, always in view beside the editor where there is room:
 * press one to add it to the tile, press it again to take it out. The same
 * fields as the "+ Measure" and "+ Group" lists, which narrower editors use.
 */
export function FieldPane({ sections }: { sections: readonly PaneSection[] }) {
  const [search, setSearch] = useState("");
  const shown = sections
    .map((section) => ({
      ...section,
      groups: filterGroups(section.groups, search, section.hidden ?? new Set()),
    }))
    .filter((section) => section.groups.length > 0);
  return (
    <aside aria-label="Fields" className="flex min-h-0 min-w-0 flex-col gap-2">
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
          <div key={section.title} role="group" aria-label={`${section.title} fields`}>
            <h3 className="px-2 pb-1 text-xs font-medium text-muted-foreground">{section.title}</h3>
            {section.groups.map((group) => (
              <div key={group.heading ?? ""}>
                {group.heading ? (
                  <h4 className="px-2 pb-0.5 pt-1.5 text-xs text-muted-foreground">
                    {group.heading}
                  </h4>
                ) : null}
                {group.options.map((option) => {
                  const on = section.picked.has(option.name);
                  const blocked = on ? null : section.disabledReason;
                  const { icon: Icon } = option;
                  return (
                    <button
                      key={option.name}
                      type="button"
                      aria-pressed={on}
                      disabled={Boolean(blocked)}
                      title={blocked ?? option.description ?? option.name}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-[5px] px-2 py-1 text-left text-base text-foreground outline-none hover:bg-accent-soft focus-visible:ring-2 focus-visible:ring-ring disabled:text-muted-foreground disabled:hover:bg-transparent",
                        on && "bg-accent-soft font-medium",
                      )}
                      onClick={() => section.onToggle(option.name)}
                    >
                      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{option.label}</span>
                      {on ? <Picked aria-hidden className="size-3.5 shrink-0" /> : null}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        ))}
        {shown.length === 0 ? (
          <p className="px-2 text-base text-muted-foreground">
            {search.trim() ? "No fields match." : "Pick a dataset to see its fields."}
          </p>
        ) : null}
      </div>
    </aside>
  );
}
