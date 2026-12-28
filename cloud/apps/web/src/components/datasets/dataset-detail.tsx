"use client";
import { useId, type ReactNode } from "react";
import type { AnyDataset } from "@/lib/contracts";
import {
  dimensionRows,
  filterRows,
  measureRows,
  relationshipRows,
  segmentRows,
} from "@/components/datasets/model-table";
import {
  measureColumns,
  dimensionColumns,
  filterColumns,
  relationshipColumns,
  segmentColumns,
} from "./data-model-columns";
import { datasetTimeSummary } from "@/lib/datasets/contract-features";
import { FieldTable } from "./field-table";
import { CurrentRowsBadge } from "./current-rows-badge";
import { DatabaseBadge } from "./database-badge";
import { DatasetHeadingProvider } from "./dataset-heading";
import { DATASET_PAGES, type DatasetPageId } from "./model-navigation";

/** How many of each field a dataset has, as its sidebar lists them. */
export function datasetPageCounts(
  dataset: AnyDataset,
  overrides: Partial<Record<DatasetPageId, number | undefined>> = {},
): Partial<Record<DatasetPageId, number>> {
  return {
    measures: overrides.measures ?? measureRows(dataset).length,
    dimensions: overrides.dimensions ?? dimensionRows(dataset).length,
    filters: overrides.filters ?? filterRows(dataset).length,
    relationships: relationshipRows(dataset).length,
  };
}

/** A contract 3 dataset's named segments, under its filters; nothing when it has none. */
function DatasetSegments({ dataset }: { dataset: AnyDataset }) {
  const headingId = useId();
  const rows = segmentRows(dataset);
  if (!rows.length) return null;
  return (
    <section aria-labelledby={headingId} className="mt-6 flex min-w-0 flex-col gap-2">
      <h3 id={headingId} className="text-lg font-semibold text-foreground">
        Segments
      </h3>
      <p className="text-base text-text-dim">
        Named row conditions a query can apply by name with <code>segments</code>.
      </p>
      <FieldTable columns={segmentColumns} data={rows} kind="segment" />
    </section>
  );
}

/**
 * One of a dataset's pages: its measures, dimensions, custom filters,
 * or relationships. Read-only unless the draft editor
 * supplies the page's editable content.
 */
export function DatasetDetail({
  dataset,
  tab,
  measureContent,
  dimensionContent,
  filterContent,
  actions,
}: {
  dataset: AnyDataset;
  tab: DatasetPageId;
  measureContent?: ReactNode;
  dimensionContent?: ReactNode;
  filterContent?: ReactNode;
  /** At the right of the page title, e.g. the draft editor's "Remove dataset". */
  actions?: ReactNode;
}) {
  const titleId = useId();
  const timeSummary = datasetTimeSummary(dataset);
  const title = DATASET_PAGES.find((page) => page.value === tab)?.label ?? "Measures";
  let content: ReactNode;
  if (tab === "dimensions")
    content = dimensionContent ?? (
      <FieldTable columns={dimensionColumns} data={dimensionRows(dataset)} kind="dimension" />
    );
  else if (tab === "filters")
    content = (
      <>
        {filterContent ?? (
          <FieldTable columns={filterColumns} data={filterRows(dataset)} kind="filter" />
        )}
        <DatasetSegments dataset={dataset} />
      </>
    );
  else if (tab === "relationships")
    content = (
      <FieldTable
        columns={relationshipColumns}
        data={relationshipRows(dataset)}
        kind="relationship"
      />
    );
  else
    content = measureContent ?? (
      <FieldTable columns={measureColumns} data={measureRows(dataset)} kind="measure" />
    );

  return (
    <section aria-labelledby={titleId} className="flex min-w-0 flex-col gap-3">
      {/* The table draws the title at the start of its toolbar: one header row. */}
      <DatasetHeadingProvider
        value={
          <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2">
            <h2 id={titleId} className="text-xl font-semibold text-foreground">
              {title}
            </h2>
            <DatabaseBadge source={dataset.source} />
            <CurrentRowsBadge dataset={dataset} />
            {timeSummary ? <span className="text-xs text-text-dim">{timeSummary}</span> : null}
            {actions}
          </div>
        }
      >
        <div className="flex min-w-0 flex-col">{content}</div>
      </DatasetHeadingProvider>
    </section>
  );
}
