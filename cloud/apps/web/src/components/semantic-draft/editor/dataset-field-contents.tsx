"use client";
import type { ReactNode } from "react";
import type { DiscoveredColumn } from "@hypequery/onboard-engine/introspection";
import { protocolTypeOf } from "@hypequery/onboard-engine/field-type";
import { tupleElementOfSource } from "@hypequery/onboard-engine/tuple-elements";
import { nextName } from "@/lib/semantic-draft/edits/dataset-edits";
import {
  dimensionDependents,
  editorDependentLabels,
} from "@/lib/semantic-draft/contract/dimension-dependencies";
import { filterDependents } from "@/lib/semantic-draft/contract/filter-dependencies";
import { defaultFilterOperators } from "@/lib/semantic-draft/contract/field-filters";
import type { DimensionEdit } from "@/lib/semantic-draft/contract/dimension-input";
import type { FilterEdit } from "@/lib/semantic-draft/contract/filter-input";
import { measureFormulaNode } from "@/lib/semantic-draft/contract/formula-builder";
import { suggestDatasetFields } from "@/lib/semantic-draft/contract/field-suggestions";
import type { rowChangesOf } from "@/lib/semantic-draft/review/row-changes";
import { DimensionEditingTable } from "./dimension-editing-table";
import { DatasetMoreMenu, type DatasetRemoval } from "./dataset-more-menu";
import { FilterEditingTable } from "./filter-editing-table";
import { MeasureEditingTable } from "./measure-editing-table";
import type { MeasurePreview } from "../../../lib/semantic-draft/client/measure-editor";
import { rowEditingHandlers } from "./row-editing";
import type { useDatasetEditSession } from "./use-dataset-edit-session";
import type { DraftState } from "@/lib/semantic-draft/draft-state";

/**
 * The draft editor's Measures, Dimensions and Filters tabs: each table with
 * its row handlers, field suggestions and validation. One row edits at a time.
 */
export function datasetFieldContents({
  state,
  edit,
  validation,
  columns,
  tupleElements = [],
  datasetIndex,
  disabled,
  checking,
  setError,
  changes,
  toolbarStart,
  removal,
}: {
  state: DraftState;
  edit: ReturnType<typeof useDatasetEditSession>;
  validation: MeasurePreview | null;
  /** The source table's supported columns. */
  columns: readonly DiscoveredColumn[];
  /** Named tuple elements of the source table, as `column.element` columns a dimension can read. */
  tupleElements?: readonly DiscoveredColumn[];
  datasetIndex: number;
  disabled: boolean;
  checking: boolean;
  setError: (error: string | null) => void;
  changes: ReturnType<typeof rowChangesOf> | null;
  toolbarStart: ReactNode;
  /** Remove dataset, in each tab's ⋯ menu; none when the draft is read-only. */
  removal?: DatasetRemoval;
}): { measures: ReactNode; dimensions: ReactNode; filters: ReactNode } {
  const { session, setSession, dataset, datasetName, rowEditing } = edit;
  const { edits, editor, dimensions, dimensionEditor, filters, filterEditor } = edit;
  const valid = Boolean(validation?.ok);
  const columnNames = columns.map((column) => column.name);
  const shared = { checking, valid, issues: validation?.issues, datasetIndex, toolbarStart };
  const common = { valid, clearError: () => setError(null), blocked: setError };

  const suggestions = dataset
    ? suggestDatasetFields(dataset, [...columns, ...tupleElements], edits, dimensions)
    : [];
  const accept = (suggestion: (typeof suggestions)[number]) => {
    if (disabled || rowEditing || checking || !suggestions.some((s) => s.id === suggestion.id))
      return;
    setError(null);
    if (suggestion.kind === "measure")
      setSession({ ...session, edits: [...edits, suggestion.edit] });
    else setSession({ ...session, dimensions: [...dimensions, suggestion.edit] });
  };
  // The tab's ⋯ menu: its suggestions (in a modal) and Remove dataset.
  const moreMenu = (kind?: "measure" | "dimension") => (
    <DatasetMoreMenu
      {...(kind ? { kind } : {})}
      suggestions={suggestions}
      suggestionsDisabled={disabled || rowEditing || checking}
      onAccept={accept}
      {...(removal ? { removal } : {})}
    />
  );

  const filterHandlers = rowEditingHandlers({
    ...common,
    rows: filters,
    editor: filterEditor,
    candidate: edit.filterCandidate,
    // A filter on a dimension makes it filterable, so the next save keeps it.
    commit: (rows, next) =>
      setSession({
        ...session,
        filters: rows ?? filters,
        dimensions: dimensions.map((dimension) =>
          !dimension.filterable && (rows ?? []).some((row) => row.field === dimension.name)
            ? { ...dimension, filterable: true }
            : dimension,
        ),
        filterEditor: next,
      }),
    newRow: () => {
      const field =
        dimensions.find(
          (dimension) =>
            dimension.field && !filters.some((filter) => filter.name === dimension.name),
        )?.name ??
        columnNames.find((column) => !filters.some((filter) => filter.name === column)) ??
        "";
      return { name: field, field, operators: ["eq"], label: "", description: "" };
    },
    dependentsOf: (name) => filterDependents(state.draft, datasetName, name),
  });
  const toggleFilterable = (target: DimensionEdit) => {
    if (disabled || rowEditing || checking) return;
    setError(null);
    setSession({
      ...session,
      dimensions: dimensions.map((dimension) =>
        dimension === target ? { ...dimension, filterable: !dimension.filterable } : dimension,
      ),
      // Turning it off removes its filter; the server does the same on save.
      filters: target.filterable
        ? filters.filter(
            (filter) =>
              filter.field !== target.name ||
              filterDependents(state.draft, datasetName, filter.name).length > 0,
          )
        : filters,
    });
  };
  const generatedFilter = (filter: FilterEdit) => {
    const dimension = dimensions.find((item) => item.name === filter.name);
    return Boolean(
      dimension &&
      filter.field === filter.name &&
      !filter.label &&
      !filter.description &&
      filter.operators.join() === defaultFilterOperators(dimension.type).join(),
    );
  };
  const dimensionHandlers = rowEditingHandlers({
    ...common,
    rows: dimensions,
    editor: dimensionEditor,
    candidate: edit.dimensionCandidate,
    commit: (rows, next) =>
      setSession({ ...session, dimensions: rows ?? dimensions, dimensionEditor: next }),
    newRow: () => ({
      name: nextName("dimension", dimensions),
      type: columns[0] ? (protocolTypeOf(columns[0].type) ?? "string") : "string",
      field: columns[0]?.name ?? "",
      label: "",
      description: "",
      filterable: true,
      groupable: true,
    }),
    dependentsOf: (name) =>
      editorDependentLabels(dimensionDependents(state.draft, datasetName, name)),
  });
  const measureHandlers = rowEditingHandlers({
    ...common,
    rows: edits,
    editor,
    candidate: edit.candidate,
    commit: (rows, next) => setSession({ ...session, edits: rows ?? edits, editor: next }),
    newRow: () => ({
      name: nextName("measure", edits),
      type: "count",
      field: columnNames[0] ?? "",
      formula: "",
      label: "",
      description: "",
      format: "",
      currency: "",
    }),
    dependentsOf: (name, index) =>
      validation?.references?.flatMap((reference, i) =>
        i !== index && reference.measures.includes(name) ? [edits[i]!.name] : [],
      ) ?? [],
  });

  return {
    filters: (
      <FilterEditingTable
        {...shared}
        {...filterHandlers}
        changes={changes?.filter}
        toolbarEnd={moreMenu()}
        edits={filters}
        baseline={edit.baselineFilters}
        editor={filterEditor}
        isGenerated={generatedFilter}
        sourceFields={[
          ...dimensions
            .filter((dimension) => dimension.field)
            .map((dimension) => ({ name: dimension.name, type: dimension.type })),
          ...columns.map((column) => ({
            name: column.name,
            type: protocolTypeOf(column.type) ?? "",
          })),
        ].filter(
          (field, index, all) =>
            field.type && all.findIndex((item) => item.name === field.name) === index,
        )}
        disabled={disabled || Boolean(editor) || Boolean(dimensionEditor)}
      />
    ),
    dimensions: (
      <DimensionEditingTable
        {...shared}
        {...dimensionHandlers}
        changes={changes?.dimension}
        toolbarEnd={moreMenu("dimension")}
        edits={dimensions}
        baseline={edit.baselineDimensions}
        editor={dimensionEditor}
        onToggleFilterable={toggleFilterable}
        sourceColumns={[...columns, ...tupleElements]}
        readOnlyNames={
          dataset?.dimensions
            .filter(
              (dimension) =>
                dimension.source.kind !== "column" &&
                !tupleElementOfSource(dimension.source, dimension.type),
            )
            .map((dimension) => dimension.name) ?? []
        }
        disabled={disabled || Boolean(editor) || Boolean(filterEditor)}
      />
    ),
    measures: (
      <MeasureEditingTable
        {...shared}
        {...measureHandlers}
        onChange={(patch, expression) =>
          measureHandlers.onChange(patch, expression ? { expression } : undefined)
        }
        changes={changes?.measure}
        toolbarEnd={moreMenu("measure")}
        edits={edits}
        stored={dataset?.measures}
        baseline={edit.baseline.edits}
        editor={editor}
        columnNames={columnNames}
        disabled={disabled || Boolean(dimensionEditor) || Boolean(filterEditor)}
        references={validation?.references}
        expression={
          editor
            ? measureFormulaNode(
                validation?.contract?.datasets.find((item) => item.name === datasetName)?.measures[
                  editor.index
                ],
              )
            : null
        }
      />
    ),
  };
}
