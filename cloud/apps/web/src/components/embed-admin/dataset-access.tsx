"use client";

import { useState } from "react";
import { RiArrowRightSLine as ChevronRight } from "@remixicon/react";
import { InfoTip } from "@/components/ui/info-tip";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SearchInput } from "@/components/ui/search-input";
import type { CatalogDataset, CatalogField } from "@/lib/embed-admin/field-catalog";
import {
  selectionCounts,
  type DatasetSelection,
  type FieldSelection,
} from "@/lib/embed-admin/permission-set-form";
import { cn } from "@/lib/utils";

function Badge({ tone = "muted", children }: { tone?: "muted" | "warning"; children: string }) {
  return (
    <span
      className={cn(
        "rounded-md px-1.5 py-0.5 text-xs font-medium",
        tone === "warning"
          ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
          : "bg-border/40 text-text-dim",
      )}
    >
      {children}
    </span>
  );
}

function FieldGroup({
  title,
  fields,
  selection,
  query,
  disabled,
  onChange,
}: {
  title: "Dimensions" | "Measures";
  fields: readonly CatalogField[];
  selection: FieldSelection;
  query: string;
  disabled: boolean;
  onChange: (next: FieldSelection) => void;
}) {
  const term = query.trim().toLowerCase();
  const shown = term
    ? fields.filter((field) => `${field.name} ${field.label}`.toLowerCase().includes(term))
    : fields;
  const chosen = new Set(selection.selected);
  const kind = title.toLowerCase();
  return (
    <fieldset className="min-w-0 space-y-2" disabled={disabled}>
      <legend className="text-base font-semibold text-foreground">{title}</legend>
      <label className="flex items-start gap-2 text-base">
        <Checkbox
          checked={selection.all}
          onChange={(event) =>
            onChange(
              event.target.checked
                ? { all: true, selected: [] }
                : { all: false, selected: fields.map((field) => field.name) },
            )
          }
        />
        <span>
          All {kind}, including ones added later
          <span className="block text-text-dim">
            Untick to choose; new {kind} then stay hidden until you add them.
          </span>
        </span>
      </label>
      {selection.all && fields.some((field) => field.sensitive) ? (
        <p className="flex flex-wrap items-center gap-1 pl-6 text-base text-text-dim">
          <Badge tone="warning">Sensitive</Badge> Includes{" "}
          {fields
            .filter((field) => field.sensitive)
            .map((field) => field.label)
            .join(", ")}
          .
        </p>
      ) : null}
      {selection.all ? null : (
        <>
          <div className="flex gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2"
              onClick={() =>
                onChange({
                  all: false,
                  selected: [
                    ...new Set([...selection.selected, ...shown.map((field) => field.name)]),
                  ],
                })
              }
            >
              Select {term ? "matching" : "all"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2"
              onClick={() => {
                const hide = new Set(shown.map((field) => field.name));
                onChange({
                  all: false,
                  selected: selection.selected.filter((name) => !hide.has(name)),
                });
              }}
            >
              Clear {term ? "matching" : "all"}
            </Button>
          </div>
          <ul className="max-h-64 space-y-1 overflow-y-auto pr-1">
            {shown.map((field) => (
              <li key={field.name}>
                <label className="flex items-start gap-2 text-base" title={field.description}>
                  <Checkbox
                    checked={chosen.has(field.name)}
                    onChange={(event) =>
                      onChange({
                        all: false,
                        selected: event.target.checked
                          ? [...selection.selected, field.name]
                          : selection.selected.filter((name) => name !== field.name),
                      })
                    }
                  />
                  <span className="min-w-0">
                    <span className="text-foreground">{field.label}</span>{" "}
                    <span className="font-mono text-text-dim">{field.name}</span>{" "}
                    {field.sensitive ? <Badge tone="warning">Sensitive</Badge> : null}
                  </span>
                </label>
              </li>
            ))}
            {shown.length === 0 ? (
              <li className="text-base text-text-dim">No {kind} match.</li>
            ) : null}
          </ul>
        </>
      )}
    </fieldset>
  );
}

/**
 * One dataset in the permission set editor: whether end users see it, and
 * which of its fields, with what stays hidden spelled out.
 */
export function DatasetAccess({
  name,
  dataset,
  value,
  disabled,
  onChange,
}: {
  name: string;
  /** Absent when the set names a dataset the Published model no longer has. */
  dataset: CatalogDataset | undefined;
  value: DatasetSelection;
  disabled: boolean;
  onChange: (next: DatasetSelection) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const counts = selectionCounts(value, dataset);
  const hidden = counts.dimensions.hidden + counts.measures.hidden;
  const total = (dataset?.dimensions.length ?? 0) + (dataset?.measures.length ?? 0);
  const summary = !value.included
    ? "Hidden"
    : !dataset
      ? "Not in the Published model"
      : hidden === 0
        ? `All ${total} fields`
        : `${total - hidden} of ${total} fields · ${hidden} hidden`;

  return (
    <Collapsible open={open && value.included} onOpenChange={setOpen}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
        <Checkbox
          checked={value.included}
          disabled={disabled}
          onChange={(event) => {
            onChange({ ...value, included: event.target.checked });
            if (event.target.checked) setOpen(true);
          }}
          aria-label={`End users can see ${name}`}
        />
        <CollapsibleTrigger asChild disabled={!value.included || !dataset}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 min-w-0 flex-1 justify-start gap-2 px-1 text-left hover:bg-transparent"
          >
            {dataset ? (
              <ChevronRight
                className={cn(
                  "size-4 shrink-0 text-text-dim transition-transform",
                  open && value.included && "rotate-90",
                  !value.included && "opacity-0",
                )}
              />
            ) : null}
            <span className="font-mono text-base font-medium text-foreground">{name}</span>
            {dataset && !dataset.tenantScoped ? (
              <Badge tone="warning">Same rows for every tenant</Badge>
            ) : null}
            {!dataset ? <Badge>Not published</Badge> : null}
          </Button>
        </CollapsibleTrigger>
        <span
          className={cn(
            "text-base",
            hidden > 0 && value.included ? "text-foreground" : "text-text-dim",
          )}
        >
          {summary}
        </span>
      </div>
      {dataset ? (
        <CollapsibleContent className="pb-4 pl-7">
          {dataset.description ? (
            <p className="mb-3 text-base text-text-dim">{dataset.description}</p>
          ) : null}
          <div className="mb-3 flex items-center gap-2">
            <SearchInput
              aria-label={`Search ${name} fields`}
              placeholder="Search fields"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-8 max-w-xs"
            />
            <InfoTip about="hidden fields">
              A measure built on a hidden measure, and a joined field whose join key is hidden, stay
              hidden too. Filters follow their dimension.
            </InfoTip>
          </div>
          <div className="grid gap-5 md:grid-cols-2">
            <FieldGroup
              title="Dimensions"
              fields={dataset.dimensions}
              selection={value.dimensions}
              query={query}
              disabled={disabled}
              onChange={(dimensions) => onChange({ ...value, dimensions })}
            />
            <FieldGroup
              title="Measures"
              fields={dataset.measures}
              selection={value.measures}
              query={query}
              disabled={disabled}
              onChange={(measures) => onChange({ ...value, measures })}
            />
          </div>
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}
