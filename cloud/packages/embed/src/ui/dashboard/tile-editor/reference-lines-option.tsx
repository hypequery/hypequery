"use client";

import { useState } from "react";
import { RiAddLine as Add, RiCloseLine as Remove } from "@remixicon/react";
import { Button } from "../../button";
import type { ChartSpec } from "../lib/document";
import {
  NumberOption,
  OptionRow,
  OptionSection,
  SelectOption,
  TextOption,
} from "./option-controls";

/**
 * A chart's reference lines in the tile editor's Display tab: a
 * target at a fixed value, or a column's average, least, most or median,
 * each with an optional label. Saved as `chart.referenceLines`.
 */

type ReferenceLine = NonNullable<ChartSpec["referenceLines"]>[number];
type Aggregate = Extract<ReferenceLine, { aggregate: unknown }>["aggregate"];
type Kind = "value" | Aggregate;

/** As many as a chart spec holds (`referenceLineSchema`). */
export const MAX_REFERENCE_LINES = 5;

/** How the chart names a column's line ("Average Revenue": `AGGREGATE_WORDS` in `cartesian-layout.ts`). */
const AGGREGATE_WORDS: Readonly<Record<Aggregate, string>> = {
  avg: "Average",
  min: "Lowest",
  max: "Highest",
  median: "Median",
};

const KINDS: readonly { readonly value: Kind; readonly label: string }[] = [
  { value: "value", label: "Fixed value" },
  { value: "avg", label: "Average of" },
  { value: "min", label: "Lowest of" },
  { value: "max", label: "Highest of" },
  { value: "median", label: "Median of" },
];

/** A line as edited: a fixed line has no value until one is typed, and isn't saved till then. */
type Draft = {
  readonly key: number;
  readonly kind: Kind;
  readonly field?: string;
  readonly value?: number;
  readonly label?: string;
};

let keys = 0;

const draftOf = (line: ReferenceLine): Draft =>
  "value" in line
    ? { key: keys++, kind: "value", value: line.value, label: line.label }
    : { key: keys++, kind: line.aggregate, field: line.field, label: line.label };

function lineOf(draft: Draft): ReferenceLine | null {
  const label = draft.label === undefined ? {} : { label: draft.label };
  if (draft.kind === "value")
    return draft.value === undefined ? null : { value: draft.value, ...label };
  return draft.field ? { field: draft.field, aggregate: draft.kind, ...label } : null;
}

const linesOf = (drafts: readonly Draft[]) =>
  drafts.flatMap((draft) => {
    const line = lineOf(draft);
    return line ? [line] : [];
  });

/** The name the chart gives a line with no label of its own; a fixed line shows just its value. */
export function defaultReferenceLabel(
  line: { readonly kind: Kind; readonly field?: string },
  label: (field: string) => string,
): string | null {
  return line.kind === "value" || !line.field
    ? null
    : `${AGGREGATE_WORDS[line.kind]} ${label(line.field)}`;
}

export function ReferenceLinesOption({
  lines,
  columns,
  percent = false,
  onLines,
}: {
  lines: ChartSpec["referenceLines"];
  /** The chart's value columns, by the names it shows them under. */
  columns: readonly { readonly value: string; readonly label: string }[];
  /** A 100% stacked chart draws none. */
  percent?: boolean;
  onLines: (lines: ChartSpec["referenceLines"]) => void;
}) {
  const [drafts, setDrafts] = useState<readonly Draft[]>(() => (lines ?? []).map(draftOf));
  // The lines as last seen: when they change from outside (not by an edit here), start over from them.
  const [seen, setSeen] = useState(lines);
  if (lines !== seen) {
    setSeen(lines);
    if (JSON.stringify(lines ?? []) !== JSON.stringify(linesOf(drafts)))
      setDrafts((lines ?? []).map(draftOf));
  }

  const commit = (next: readonly Draft[]) => {
    setDrafts(next);
    const saved = linesOf(next);
    onLines(saved.length ? saved : undefined);
  };
  const edit = (key: number, patch: Partial<Omit<Draft, "key">>) =>
    commit(drafts.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)));

  const labelOf = (field: string) =>
    columns.find((column) => column.value === field)?.label ?? field;
  // A line on a column the chart no longer draws keeps it on offer, so it reads as what it is.
  const offered = (field: string | undefined) =>
    field && !columns.some((column) => column.value === field)
      ? [...columns, { value: field, label: field }]
      : columns;
  const kinds = columns.length ? KINDS : KINDS.filter((kind) => kind.value === "value");

  return (
    <OptionSection
      title="Reference lines"
      info="A target, or a measure's average, lowest, highest or median, drawn across the chart."
    >
      {drafts.map((draft, index) => {
        const name = `Reference line ${index + 1}`;
        const fallback = defaultReferenceLabel(draft, labelOf);
        return (
          <OptionRow key={draft.key} label={`Line ${index + 1}`}>
            <SelectOption
              label={`${name} kind`}
              value={draft.kind}
              autoLabel={null}
              options={kinds}
              // A column's line starts on the chart's first value column.
              onChange={(kind) =>
                kind && edit(draft.key, { kind, field: draft.field ?? columns[0]?.value })
              }
            />
            {draft.kind === "value" ? (
              <NumberOption
                label={`${name} value`}
                placeholder="Value"
                value={draft.value}
                onChange={(value) => edit(draft.key, { value })}
              />
            ) : (
              <SelectOption
                label={`${name} column`}
                value={draft.field}
                autoLabel={null}
                options={offered(draft.field)}
                onChange={(field) => field && edit(draft.key, { field })}
              />
            )}
            <TextOption
              label={`${name} label`}
              placeholder={fallback ?? "Label"}
              maxLength={60}
              value={draft.label}
              onChange={(label) => edit(draft.key, { label })}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`Remove ${name.toLowerCase()}`}
              className="size-7 p-0 text-muted-foreground"
              onClick={() => commit(drafts.filter((other) => other.key !== draft.key))}
            >
              <Remove aria-hidden className="size-4" />
            </Button>
          </OptionRow>
        );
      })}
      <div className="flex flex-wrap items-center gap-2 text-base">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-base"
          disabled={drafts.length >= MAX_REFERENCE_LINES}
          title={
            drafts.length >= MAX_REFERENCE_LINES
              ? `A chart takes up to ${MAX_REFERENCE_LINES} lines.`
              : undefined
          }
          onClick={() => setDrafts([...drafts, { key: keys++, kind: "value" }])}
        >
          <Add aria-hidden className="size-4" />
          Add line
        </Button>
        {percent && drafts.length ? (
          <span className="text-xs text-muted-foreground">
            A 100% stacked chart doesn&apos;t draw them.
          </span>
        ) : null}
      </div>
    </OptionSection>
  );
}
