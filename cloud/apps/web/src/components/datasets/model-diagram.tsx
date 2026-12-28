"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { isTimeMeasure, type AnyDataset, type AnyMeasure } from "@/lib/contracts";
import { RiCloseLine as Close } from "@remixicon/react";
import {
  TileData,
  type AnalysisTile,
  type DashboardSource,
} from "@hypequery/embed/internal/dashboard";
import { AnswerSourceProvider, type AnswerSource } from "@hypequery/embed/internal/ui";
import { Button, IconButton } from "@/components/ui/button";
import { DataModelCanvas } from "./data-model-canvas";
import { DatabaseBadge } from "./database-badge";
import { PANEL_MAX_HEIGHT, useResizablePanel } from "./use-resizable-panel";
import { dimensionRows, measureRows, relationshipRows } from "./model-table";

/** The rows the panel previews: the first page of a table over the dataset. */
export const PREVIEW_ROWS = 20;
/** Fields the preview groups by: a few, so the rows stay readable. */
const PREVIEW_FIELDS = 6;

/**
 * Where the panel's rows come from: the host's tile runner and answer source
 * (Production, as the member), or nothing, with why, e.g. in a draft, where
 * Production's tiles don't apply.
 */
export type DiagramRowPreview =
  | { readonly runTile: DashboardSource["runTile"]; readonly answers: AnswerSource }
  | { readonly unavailable: string };

/** The table tile the panel runs: the dataset's first few dimensions, first 20 rows. */
export function previewTile(dataset: AnyDataset): AnalysisTile | null {
  const dimensions = dataset.dimensions.filter((dimension) => dimension.groupable);
  // A window or shift measure needs a grain and a time range, which a preview doesn't set.
  const measures = (dataset.measures as readonly AnyMeasure[]).filter(
    (measure) => !isTimeMeasure(measure),
  );
  const fields = (dimensions.length ? dimensions : measures).slice(0, PREVIEW_FIELDS);
  if (!fields.length) return null;
  const labels = Object.fromEntries(
    fields.flatMap((field) =>
      field.label && field.label !== field.name ? [[field.name, field.label.slice(0, 120)]] : [],
    ),
  );
  const names = fields.map((field) => field.name);
  return {
    id: `preview-${dataset.name.replace(/[^A-Za-z0-9_-]/g, "_")}`.slice(0, 64),
    title: `${dataset.name} preview`.slice(0, 120),
    dataset: dataset.name,
    query: {
      ...(dimensions.length ? { dimensions: names } : { measures: names }),
      limit: PREVIEW_ROWS,
    },
    chart: {
      type: "table",
      table: { pageSize: 25, density: "compact" },
      ...(Object.keys(labels).length ? { labels } : {}),
    },
  };
}

/**
 * The Diagram: the model's canvas, where choosing a dataset opens its
 * details in a panel under the canvas, without leaving the page. The panel's top
 * edge drags (or takes the arrow keys) to resize, and the canvas keeps the rest, so
 * its controls are never covered. "Open dataset" goes to its Measures.
 */
export function ModelDiagram({
  datasets,
  rows,
  onOpenDataset,
  layoutKey,
}: {
  datasets: readonly AnyDataset[];
  rows: DiagramRowPreview;
  onOpenDataset: (dataset: string) => void;
  /** Names this model, so where tables were dragged to is remembered. */
  layoutKey?: string;
}) {
  const [open, setOpen] = useState<string | null>(null);
  // Each choice asks the canvas to bring that table into the part it still shows.
  const [focus, setFocus] = useState<{ dataset: string; revision: number } | null>(null);
  const { container, height, dragging, handle } = useResizablePanel();
  const dataset = open ? datasets.find((item) => item.name === open) : undefined;
  return (
    <div ref={container} className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <DataModelCanvas
        fullBleed
        datasets={datasets}
        selectedDataset={dataset?.name}
        persistKey={layoutKey}
        focusRequest={focus}
        onSelect={(name) => {
          setOpen(name);
          setFocus((current) => ({ dataset: name, revision: (current?.revision ?? 0) + 1 }));
        }}
      />
      {dataset ? (
        <DatasetPanel
          key={dataset.name}
          dataset={dataset}
          rows={rows}
          resize={{ height, dragging, handle }}
          onOpen={() => onOpenDataset(dataset.name)}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}

function FieldList({
  title,
  items,
}: {
  title: string;
  items: readonly { key: string; label: ReactNode; detail: string }[];
}) {
  return (
    <section aria-label={title}>
      <h3 className="pb-1 text-base font-medium text-foreground">
        {title} <span className="font-normal text-text-dim">{items.length}</span>
      </h3>
      {items.length ? (
        <ul className="space-y-0.5">
          {items.map((item) => (
            <li key={item.key} className="flex min-w-0 items-baseline gap-2 text-base">
              <span className="min-w-0 truncate text-foreground">{item.label}</span>
              <span className="shrink-0 truncate text-xs text-text-dim">{item.detail}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-base text-text-dim">None</p>
      )}
    </section>
  );
}

/** A dataset's details over the bottom of the Diagram; Esc or the close button puts it away. */
export function DatasetPanel({
  dataset,
  rows,
  resize,
  onOpen,
  onClose,
}: {
  dataset: AnyDataset;
  rows: DiagramRowPreview;
  resize: Omit<ReturnType<typeof useResizablePanel>, "container">;
  onOpen: () => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) close.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const tile = previewTile(dataset);

  return (
    <section
      ref={panel}
      tabIndex={-1}
      aria-label={`${dataset.name} details`}
      style={{ height: resize.height, maxHeight: PANEL_MAX_HEIGHT }}
      className="relative z-20 flex shrink-0 flex-col border-t border-border bg-bg outline-none animate-in fade-in-0 slide-in-from-bottom-4 motion-reduce:animate-none"
    >
      <div
        {...resize.handle}
        className={`absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize touch-none after:absolute after:inset-x-0 after:top-[3px] after:h-0.5 after:transition-colors hover:after:bg-accent/40 focus-visible:outline-none focus-visible:after:bg-accent/60 ${resize.dragging ? "after:bg-accent/60" : ""}`}
      />
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
        <h2 className="min-w-0 truncate text-lg font-semibold text-foreground">{dataset.name}</h2>
        <DatabaseBadge source={dataset.source} />
        <span className="flex-1" />
        <Button type="button" variant="outline" size="sm" onClick={onOpen}>
          Open dataset
        </Button>
        <IconButton
          type="button"
          variant="ghost"
          tooltip="Close"
          aria-label={`Close ${dataset.name} details`}
          className="size-8 text-text-dim"
          onClick={onClose}
        >
          <Close aria-hidden />
        </IconButton>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-auto md:flex-row md:overflow-hidden">
        <div className="shrink-0 space-y-4 px-4 py-3 md:w-72 md:overflow-y-auto md:border-r md:border-border">
          <FieldList
            title="Measures"
            items={measureRows(dataset).map((row) => ({
              key: row.name,
              label: row.label,
              detail: row.type,
            }))}
          />
          <FieldList
            title="Dimensions"
            items={dimensionRows(dataset).map((row) => ({
              key: row.name,
              label: row.label,
              detail: row.type,
            }))}
          />
          <FieldList
            title="Relationships"
            items={relationshipRows(dataset).map((row) => ({
              key: row.name,
              label: `${row.name} → ${row.target}`,
              detail: row.cardinality,
            }))}
          />
        </div>
        <section aria-label="Rows preview" className="min-w-0 flex-1 px-4 py-3 md:overflow-auto">
          <h3 className="pb-2 text-base font-medium text-foreground">First {PREVIEW_ROWS} rows</h3>
          {"unavailable" in rows ? (
            <p className="text-base text-muted-foreground">{rows.unavailable}</p>
          ) : tile ? (
            <AnswerSourceProvider source={rows.answers}>
              <TileData tile={tile} run={{ kind: "preview" }} runTile={rows.runTile} eager />
            </AnswerSourceProvider>
          ) : (
            <p className="text-base text-muted-foreground">This dataset has no fields to show.</p>
          )}
        </section>
      </div>
    </section>
  );
}
