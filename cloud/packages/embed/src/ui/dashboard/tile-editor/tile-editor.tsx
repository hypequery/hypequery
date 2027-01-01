"use client";

import { useMemo, useState } from "react";
import { RiAddLine as Add } from "@remixicon/react";
import { resultFields, seriesNames, type AnswerSource, type Row } from "../../index";
import { Button } from "../../button";
import { describeFilter } from "../../describe-query";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../../tabs";
import {
  filterNamesOf,
  type AnalysisTile,
  type ChartDisplay,
  type TileFilter,
} from "../lib/document";
import { chartWithModel, withDisplayDefaults } from "../lib/chart-labels";
import { comparesTotal, takesCompare, type DashboardDatasetFilters } from "../lib/tile-query";
import { useDashboardSource } from "../source";
import { valueLoader } from "../filters/value-loader";
import { TileDisplayOptions } from "./display-controls";
import { EncodingControls } from "./encoding-controls";
import {
  FilterConditions,
  TileFiltersEditor,
  type DashboardFiltersInView,
} from "./tile-filters-editor";
import type { DashboardTileContent } from "../lib/edits";
import type { DashboardDatasetFields } from "../lib/field-catalog";
import { CHART_TYPE_META, ChartTypePicker } from "./chart-types";
import { FieldChip, SentenceRow } from "./field-chip";
import {
  chipLabel,
  dimensionOptions,
  isTimeType,
  joinedMeasureNames,
  measureFilterBlocked,
  measureOptions,
  measureShapes,
} from "./field-options";
import {
  EDITOR_COLUMNS,
  EDITOR_CONTROLS,
  EDITOR_GRID,
  EDITOR_PANE_COLUMNS,
  EDITOR_PREVIEW,
} from "./editor-layout";
import { FieldPane, type PaneEntry } from "./field-pane";
import { FieldAdder } from "./field-picker";
import { MissingNotice } from "./missing-notice";
import { GrainPicker, MoreOptions } from "./query-controls";
import { CalculationControls } from "./calculation-controls";
import type { QueryCalculation } from "../lib/calculations";
import { withMeasureFilter, withoutMeasure, withoutMeasureFilter } from "./measure-filter";
import { MeasureOptionsPanel, type WholeTileCompare } from "./measure-options-panel";
import {
  SaveAsMeasureButton,
  filterSaveReason,
  formulaSaveReason,
  type SaveAsMeasureAction,
  type SaveAsMeasureRequest,
} from "./save-as-measure";
import {
  measureOptionsOf,
  optionSummary,
  ownedCalculations,
  type OptionContext,
  optionReasons,
} from "./measure-options";
import {
  MAX_CALCULATIONS,
  calculationName,
  fitCalculationsToGrain,
  takenNames,
  withoutInputs,
} from "./calculation-draft";
import { pairDayBounds } from "../lib/tile-dates";
import {
  HavingControls,
  SegmentPicker,
  TimeOptions,
  TopControls,
  showsTimeOptions,
  timeSummaries,
} from "./result-controls";
import { parseTimezone } from "./result-draft";
import { OptionSection } from "./option-controls";
import {
  MAX_FIELDS,
  MAX_LIMIT,
  buildTile,
  calculationColumnLabels,
  chartChoices,
  draftOf,
  draftQuery,
  filteredLabel,
  filteredName,
  isEmptyQuery,
  labeller,
  measureColumns,
  missingFields,
  pickedMeasures,
  suggestedTitle,
  UNTITLED_TILE,
  withoutMadeLabels,
  type FilteredMeasure,
  type TileDraft,
} from "./tile-draft";
import { EditorActions } from "./editor-actions";
import { TileTitleField } from "./tile-title-field";
import { TilePreview } from "./tile-preview";
import { useDirty } from "./use-dirty";
import { useSaveTile } from "./use-save-tile";
import { useWideEnough } from "./use-wide-enough";
import { cn } from "../../utils";

/** The editor's width from which its fields are listed beside it. */
const FIELD_PANE_REM = 60;

function parseLimit(text: string): { value: number | null; error: string | null } {
  if (!text.trim()) return { value: null, error: null };
  const value = Number(text);
  return Number.isInteger(value) && value >= 1 && value <= MAX_LIMIT
    ? { value, error: null }
    : { value: null, error: `A whole number from 1 to ${MAX_LIMIT.toLocaleString("en")}.` };
}

const without = (list: readonly string[], name: string) => list.filter((item) => item !== name);

export type TileEditorTab = "data" | "filters" | "display";

/** The editor's body, mounted per opening so each starts from the tile as saved. */
/**
 * The tile editor's form on its own: the dialog's body, which a host
 * may also give a page of its own (the app's tile editor route). Outside a
 * dialog, `onCancel` closes it.
 */
export function TileEditorForm({
  fields,
  catalog: filtersCatalog,
  initial,
  initialTab,
  defaults,
  dashboardFilters,
  source,
  saveLabel,
  onSave,
  onCancel,
  onDirty,
  onSaveAsMeasure,
  id,
  actionsSlot,
  fieldPane = false,
}: {
  fields: readonly DashboardDatasetFields[];
  catalog: readonly DashboardDatasetFilters[];
  initial?: AnalysisTile;
  /** Which tab opens first; by default the one the layout leads with. */
  initialTab?: TileEditorTab;
  defaults: ChartDisplay | undefined;
  dashboardFilters: DashboardFiltersInView | undefined;
  source: AnswerSource | undefined;
  saveLabel: string | undefined;
  /** Resolves false when it didn't save, which keeps the editor open. */
  onSave: (tile: DashboardTileContent) => void | Promise<unknown>;
  /** Cancel outside a dialog; inside one, Cancel closes the dialog. */
  onCancel?: () => void;
  /** Whether the tile differs from the one it opened with, e.g. to warn before leaving a page. */
  onDirty?: (dirty: boolean) => void;
  /** The form's id, so a button outside it can save it (`form=`), e.g. "Apply" as a page closes. */
  id?: string;
  /** Where Cancel and Save go instead of the form's foot; null until it is on the page. */
  actionsSlot?: HTMLElement | null | undefined;
  /** Saves a filtered measure or a ratio into the host's model; not offered when absent. */
  onSaveAsMeasure?: (request: SaveAsMeasureRequest) => void;
  /** Lists the dataset's fields beside the editor when it is wide enough, e.g. on a page. */
  fieldPane?: boolean;
}) {
  const { ref: formRef, wide } = useWideEnough<HTMLFormElement>(FIELD_PANE_REM);
  // Unset until a tab is asked for or pressed: the first one, whichever the layout leads with.
  const [chosenTab, setTab] = useState(initialTab);
  const { saving, error: saveError, save } = useSaveTile();
  const [previewRows, setPreviewRows] = useState<readonly Row[] | null>(null);
  const [draft, setDraft] = useState<TileDraft>(() => {
    const first = draftOf(initial, fields[0]?.dataset ?? "");
    const filters = filtersCatalog.find((entry) => entry.dataset === first.dataset);
    return withoutMadeLabels(
      first,
      labeller(
        fields.find((entry) => entry.dataset === first.dataset),
        (name) => filters?.filters.find((option) => option.name === name)?.label ?? name,
      ),
    );
  });
  const [limitText, setLimitText] = useState(draft.limit === null ? "" : String(draft.limit));
  const [zoneText, setZoneText] = useState(draft.timezone ?? "");
  const catalog = fields.find((entry) => entry.dataset === draft.dataset);
  const missing = missingFields(draft, catalog);
  const limit = parseLimit(limitText);
  const zone = parseTimezone(zoneText);
  const filterCatalog = filtersCatalog.find((entry) => entry.dataset === draft.dataset);
  const { answers } = useDashboardSource();
  const loadValues = useMemo(
    () =>
      valueLoader(
        answers,
        filterCatalog ? [filterCatalog] : [],
        { filters: [], dateRange: null },
        new Date(),
      ),
    [answers, filterCatalog],
  );
  const filterLabel = (name: string) =>
    filterCatalog?.filters.find((option) => option.name === name)?.label ?? name;
  const modelLabel = labeller(catalog, filterLabel);
  const query = draftQuery(draft);
  const tile = buildTile(draft, catalog, filterLabel);
  // A chart puts its own categories or periods in order (Display, Categories). The query's order
  // shows in a table, and decides which rows a calculation's limit keeps.
  const sortsRows =
    tile.chart.type === "table" ||
    Boolean(query.calculations?.length || query.transforms?.length || query.limitBy || query.other);
  const filteredByName = new Map(draft.filtered.map((entry) => [entry.name, entry] as const));
  // Calculation columns read from their measures' labels: "Revenue (7-day trailing)".
  const columnLabels = calculationColumnLabels(draft, modelLabel);
  const fieldLabels = Object.fromEntries([
    ...(catalog?.dimensions ?? []).map((field) => [field.name, field.label] as const),
    ...(catalog?.measures ?? []).map((field) => [field.name, field.label] as const),
    ...(draft.by ? [["period", "Period"] as const] : []),
    ...draft.filtered.map((entry) => [entry.name, filteredLabel(entry, modelLabel)] as const),
    ...Object.entries(columnLabels),
  ]);
  const modelFormats = Object.fromEntries(
    (catalog?.measures ?? []).flatMap((measure) =>
      measure.format ? [[measure.name, measure.format]] : [],
    ),
  );
  const drawn = withDisplayDefaults(tile.chart, defaults);
  /** The chart as the preview draws it, for the options that depend on how it came out. */
  const preview = {
    chart: chartWithModel({ id: "preview", ...tile, chart: drawn }, fields),
    rows: previewRows,
  };
  const measureGroups = measureOptions(catalog?.measures ?? []);
  // Through a relationship: Core's calculations read the dataset's own measures only.
  const joinedMeasures = joinedMeasureNames(catalog?.measures);
  const calculationInputs = pickedMeasures(draft).filter((name) => !joinedMeasures.has(name));
  const dimensionGroups = dimensionOptions(catalog?.dimensions ?? []);
  const timeDimensions = new Set(
    catalog?.dimensions.filter((dimension) => isTimeType(dimension.type)).map((item) => item.name),
  );
  /** Changes the picked fields, dropping a sort on a field no longer picked. */
  const repick = (change: (current: TileDraft) => TileDraft) =>
    setDraft((current) => {
      const next = change(current);
      const picked = new Set([...resultFields(next), ...measureColumns(next)]);
      return { ...next, orderBy: next.orderBy.filter((order) => picked.has(order.field)) };
    });
  // The dataset's own time field, then any others a tile may group its time by.
  const [ownTime] = catalog?.timeKeys ?? [];
  const timeField =
    ownTime?.name ??
    filterCatalog?.filters.find((option) => option.name === filterCatalog.dateFilter)?.field;
  const groupsTime = (name: string) =>
    Boolean(catalog?.timeField) &&
    timeDimensions.has(name) &&
    (name === timeField || Boolean(catalog?.timeKeys?.some((key) => key.name === name)));
  /** The date the tile's periods are of, while it has them. */
  const groupedTime = draft.by ? (draft.timeKey ?? timeField) : undefined;
  const pick = (patch: Partial<TileDraft>) => repick((current) => ({ ...current, ...patch }));
  /** Groups by a field; by a date, that is a day at a time, not one row per moment. */
  const pickGroup = (name: string) =>
    pick(
      groupsTime(name)
        ? {
            by: "day",
            timeKey: name === timeField ? null : name,
            dimensions: draft.dimensions.filter((picked) => !timeDimensions.has(picked)),
          }
        : { dimensions: [...draft.dimensions, name] },
    );
  /** A change from the result controls: Top N may set the row limit, which its field shows. */
  const changeResult = (patch: Partial<TileDraft>) => {
    if ("limit" in patch) setLimitText(patch.limit == null ? "" : String(patch.limit));
    pick(patch);
  };
  const labelOf = (name: string) =>
    name === "period"
      ? "Period"
      : filteredByName.has(name)
        ? filteredLabel(filteredByName.get(name)!, modelLabel)
        : columnLabels[name]
          ? columnLabels[name]
          : catalog?.measures.some((measure) => measure.name === name)
            ? chipLabel(measureGroups, name)
            : chipLabel(dimensionGroups, name);
  // As many as the Filters tab shows: day bounds saved as two read as one date chip there.
  const filterChips = pairDayBounds(draft.filters, (name) =>
    Boolean(
      filterCatalog?.filters.some((option) => option.name === name && option.type === "timestamp"),
    ),
  ).length;
  const missingFilters = draft.filters.filter((filter) =>
    filterNamesOf([filter]).some((name) => missing.includes(name)),
  );
  const full = (picked: readonly string[]) =>
    !catalog
      ? "Pick a dataset first."
      : picked.length >= MAX_FIELDS
        ? `A tile takes at most ${MAX_FIELDS}.`
        : null;
  const filterBlockedOf = (name: string) =>
    measureFilterBlocked(catalog?.measures.find((measure) => measure.name === name));
  const chips = (
    picked: readonly string[],
    remove: (name: string) => void,
    filter?: (name: string) => void,
    options?: (name: string) => Parameters<typeof FieldChip>[0]["options"],
  ) =>
    picked.map((name) => (
      <FieldChip
        key={name}
        label={missing.includes(name) ? name : labelOf(name)}
        title={name}
        missing={missing.includes(name)}
        onFilter={filter ? () => filter(name) : undefined}
        filterBlocked={filterBlockedOf(name)}
        options={options?.(name)}
        onRemove={() => remove(name)}
      />
    ));
  // What a new calculation may not be named: the dataset's fields and the tile's columns.
  const takenColumns = [
    ...(catalog?.measures ?? []).map((field) => field.name),
    ...(catalog?.dimensions ?? []).map((field) => field.name),
    ...resultFields(draft),
    ...pickedMeasures(draft),
    ...draft.filtered.map((entry) => entry.name),
  ];
  const columnLabelOf = (name: string) => draft.chart.labels?.[name] ?? labelOf(name);
  // Each measure's own options: how it shows, what it's compared with, a per-group step.
  const optionContext = (column: string): OptionContext => ({
    calculations: draft.calculations,
    by: draft.by,
    timeField: Boolean(catalog?.timeField),
    taken: takenColumns,
    shapes: measureShapes(catalog?.measures),
    count: draft.filtered.length + draft.calculations.length,
    compared: Boolean(tile.compare),
    conditions: draft.having.length,
    limited: draft.limit !== null,
    joined: joinedMeasures.has(column),
  });
  // "Save as a measure": a measure's own filter becomes a measure with those conditions.
  const filteredSaving = (column: string): SaveAsMeasureAction | null => {
    const entry = draft.filtered.find((item) => item.name === column);
    if (!entry || !onSaveAsMeasure) return null;
    const label = filteredLabel(entry, labelOf);
    return {
      reason: filterSaveReason(entry.where),
      onSelect: () =>
        onSaveAsMeasure({
          dataset: draft.dataset,
          name: entry.name,
          label,
          description: label,
          from: { kind: "filter", measure: entry.measure, where: entry.where },
        }),
    };
  };
  // A number over its range and a chart along time are compared as a whole, with the
  // date range before. Elsewhere (a table by month) each measure is compared on its
  // own, with the period before, as is a chart whose query compares already.
  const wholeTile: WholeTileCompare | undefined =
    tile.compare || takesCompare(tile)
      ? {
          value: tile.compare
            ? tile.compare === "previous-year"
              ? "previousYear"
              : "previousPeriod"
            : null,
          reason: !filterCatalog?.dateFilter
            ? "Needs a date range, and this dataset has no date to filter by."
            : tile.compare || comparesTotal(tile)
              ? null
              : (draft.measures
                  .map((column) => optionReasons(column, optionContext(column)).compare)
                  .find(Boolean) ?? null),
          onChange: (to) =>
            pick({
              compare: to ? (to === "previousYear" ? "previous-year" : "previous-period") : null,
            }),
        }
      : undefined;
  const summaryOf = (column: string) => {
    const options = measureOptionsOf(draft.calculations, column);
    return wholeTile
      ? optionSummary({ ...options, compare: wholeTile.value }, null)
      : optionSummary(options, draft.by);
  };
  const measureOptionsFor = (column: string) =>
    missing.includes(column)
      ? undefined
      : {
          footer: (close: () => void) => {
            const saving = filteredSaving(column);
            return saving ? <SaveAsMeasureButton action={saving} onDone={close} /> : null;
          },
          summary: summaryOf(column),
          content: (
            <MeasureOptionsPanel
              column={column}
              context={optionContext(column)}
              partitions={[...draft.dimensions, ...(draft.by ? ["period"] : [])]}
              labelOf={columnLabelOf}
              wholeTile={wholeTile}
              onCalculations={(calculations) => pick({ calculations })}
            />
          ),
        };
  // Calculations no measure's options hold (ratios, ranks, chat's others) stay chips of their own.
  const ownCalculations = ownedCalculations(draft.calculations, pickedMeasures(draft));
  const [editingCalculation, setEditingCalculation] = useState<string | null>(null);
  // "Ratio of two measures" may read any two of the dataset's own measures:
  // the picked ones first, then the rest. Those not picked feed it without being drawn.
  const ratioMeasures = [
    ...calculationInputs,
    ...(catalog?.measures ?? [])
      .map((measure) => measure.name)
      .filter((name) => !joinedMeasures.has(name) && !calculationInputs.includes(name)),
  ];
  const ratio = () => {
    const [left, right] = ratioMeasures;
    if (!left || !right) return;
    const name = calculationName(
      `${left}_vs_${right}`,
      takenNames(draft.calculations, takenColumns),
    );
    pick({
      calculations: [
        ...draft.calculations,
        { name, formula: { op: "divide", args: [left, right] } },
      ],
    });
    setEditingCalculation(name);
  };
  // A ratio's chip can save it as a derived measure over the dataset's own measures.
  const ownMeasures = new Set(
    (catalog?.measures ?? [])
      .map((measure) => measure.name)
      .filter((name) => !joinedMeasures.has(name)),
  );
  const formulaSaving = onSaveAsMeasure
    ? (entry: QueryCalculation): SaveAsMeasureAction | null => {
        if (!("formula" in entry)) return null;
        const label = columnLabelOf(entry.name);
        return {
          reason: formulaSaveReason(entry.formula.args, ownMeasures, columnLabelOf),
          onSelect: () =>
            onSaveAsMeasure({
              dataset: draft.dataset,
              name: entry.name,
              label,
              description: label,
              from: { kind: "formula", formula: entry.formula },
            }),
        };
      }
    : undefined;
  const ratioBlocked =
    ratioMeasures.length < 2
      ? "Needs two measures of this dataset's own."
      : draft.filtered.length + draft.calculations.length >= MAX_CALCULATIONS
        ? `A tile takes at most ${MAX_CALCULATIONS} calculations.`
        : null;
  // A measure's own filter: the measure becomes a filtered one, its condition picked next.
  // Not by a timestamp: Core bounds time with the query's filters, not a measure's.
  const canFilterMeasures = Boolean(
    filterCatalog?.filters.some((option) => option.type !== "timestamp"),
  );
  const freshFilteredName = (measure: string) =>
    filteredName(measure, [
      ...(catalog?.measures ?? []).map((field) => field.name),
      ...(catalog?.dimensions ?? []).map((field) => field.name),
      ...resultFields(draft),
      ...measureColumns(draft),
      ...draft.filtered.map((entry) => entry.name),
    ]);
  const filterMeasure = (measure: string) =>
    repick((current) => withMeasureFilter(current, measure, freshFilteredName(measure), []));
  const changeFiltered = (entry: FilteredMeasure, where: readonly TileFilter[] | null) =>
    pick({
      filtered: where
        ? draft.filtered.map((item) => (item.name === entry.name ? { ...item, where } : item))
        : draft.filtered.filter((item) => item.name !== entry.name),
      // Calculations reading it go with it: its column is no more.
      ...(where ? {} : { calculations: withoutInputs(draft.calculations, [entry.name]) }),
    });
  // The pane's open filter, by its column. The measure stays plain until a condition is
  // picked, and is plain again if it closes with none.
  const [openFilter, setOpenFilter] = useState<string | null>(null);
  const paneFilter = (
    column: string,
    measure: string,
    where: readonly TileFilter[],
  ): PaneEntry["filter"] => {
    if (!canFilterMeasures) return undefined;
    const plain = column === measure;
    const saving = filteredSaving(column);
    return {
      blocked: filterBlockedOf(measure),
      summary: where.map((filter) => describeFilter(filter, modelLabel)).join(", ") || null,
      open: openFilter === column,
      onOpenChange: (open) => {
        setOpenFilter(open ? column : null);
        if (!open && !plain && !where.length)
          repick((current) => withoutMeasureFilter(current, column));
      },
      content: (
        <div className="space-y-3">
          <p className="text-base font-medium">Only rows where</p>
          <FilterConditions
            catalog={filterCatalog}
            filters={where}
            // The chips make field/operator/value comparisons, which a measure's filter takes.
            onFilters={(filters) => {
              const next = filters as TileFilter[];
              if (!plain)
                return pick({
                  filtered: draft.filtered.map((item) =>
                    item.name === column ? { ...item, where: next } : item,
                  ),
                });
              if (!next.length) return;
              const name = freshFilteredName(measure);
              repick((current) => withMeasureFilter(current, measure, name, next));
              setOpenFilter(name);
            }}
            loadValues={loadValues}
            label={`Conditions on ${labelOf(measure)}`}
            opensToPick
          />
          {where.length && !draft.measures.includes(measure) ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-[26px] gap-1.5 px-2 text-base font-normal text-muted-foreground [&_svg]:size-3.5"
              disabled={Boolean(full(measuresPicked))}
              onClick={() => pick({ measures: [...draft.measures, measure] })}
            >
              <Add aria-hidden />
              Also show it unfiltered
            </Button>
          ) : null}
          {saving ? (
            <SaveAsMeasureButton action={saving} onDone={() => setOpenFilter(null)} />
          ) : null}
        </div>
      ),
    };
  };
  const paneOptions = (column: string) => {
    const options = measureOptionsFor(column);
    // Saving a filtered measure is offered with its filter here.
    return options && { content: options.content, summary: options.summary };
  };
  /** How a measure is picked: on its own, with its own filter, or both. */
  const measureEntries = (measure: string): PaneEntry[] => [
    ...(draft.measures.includes(measure)
      ? [
          {
            name: measure,
            label: labelOf(measure),
            onRemove: () => repick((current) => withoutMeasure(current, measure)),
            options: paneOptions(measure),
            filter: paneFilter(measure, measure, []),
          },
        ]
      : []),
    ...draft.filtered
      .filter((entry) => entry.measure === measure)
      .map((entry) => ({
        name: entry.name,
        label: labelOf(entry.name),
        onRemove: () => changeFiltered(entry, null),
        options: paneOptions(entry.name),
        filter: paneFilter(entry.name, measure, entry.where),
      })),
  ];
  const measuresPicked = [...draft.measures, ...draft.filtered.map((entry) => entry.name)];

  const blocked = !catalog
    ? "Pick a dataset members can query on Published."
    : missing.length
      ? "Replace the fields Published lacks to see the tile."
      : null;
  // Why the tile can't be saved yet, on the greyed Save button.
  const saveBlocked = !catalog
    ? "Pick a dataset first."
    : missing.length
      ? "Remove the fields Published lacks first."
      : isEmptyQuery(query)
        ? "Pick a measure or a group first."
        : (limit.error ?? zone.error ?? undefined);
  const canSave = !saveBlocked;

  // Wide enough, the pane holds the dataset, its fields and all that is set on one of
  // them; the tabs beside it are about the tile as a whole.
  const pane = fieldPane && wide;
  // The pane holds what a tile must have, so filters lead; without it, the Data tab does.
  const tab = chosenTab ?? (pane ? "filters" : "data");
  const picksDataset = fields.length > 1 || !catalog;
  const datasetSelect = (
    <Select
      value={catalog ? draft.dataset : ""}
      onValueChange={(dataset) =>
        // Fields belong to a dataset: another one starts them afresh.
        setDraft({
          ...draftOf(undefined, dataset),
          title: draft.title,
          hideTitle: draft.hideTitle,
        })
      }
    >
      <SelectTrigger
        aria-label="Dataset"
        className={cn("gap-1.5 px-2 text-base", pane ? "h-8 w-full" : "h-7 w-auto")}
      >
        <SelectValue placeholder="Pick a dataset">{catalog?.label}</SelectValue>
      </SelectTrigger>
      <SelectContent className="max-w-80">
        {fields.map((entry) => (
          <SelectItem key={entry.dataset} value={entry.dataset} className="text-base">
            <span className="block">{entry.label}</span>
            {entry.description ? (
              <span className="block max-w-64 truncate text-xs text-muted-foreground">
                {entry.description}
              </span>
            ) : null}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  const looseCalculations = draft.calculations.filter((entry) => !ownCalculations.has(entry.name));
  const calculationControls = (
    <CalculationControls
      calculations={draft.calculations}
      only={new Set(looseCalculations.map((entry) => entry.name))}
      rows={pane}
      editing={editingCalculation}
      onEditing={setEditingCalculation}
      ratioMeasures={ratioMeasures}
      {...(formulaSaving ? { saveAsMeasure: formulaSaving } : {})}
      inputs={calculationInputs}
      shapes={measureShapes(catalog?.measures)}
      joined={pickedMeasures(draft).filter((name) => joinedMeasures.has(name))}
      partitions={[...draft.dimensions, ...(draft.by ? ["period"] : [])]}
      by={draft.by}
      conditions={draft.having.length}
      limited={draft.limit !== null}
      timeField={Boolean(catalog?.timeField)}
      count={draft.filtered.length + draft.calculations.length}
      compared={Boolean(tile.compare)}
      held={new Set((query.calculations ?? []).map((entry) => entry.name))}
      missing={missing}
      taken={takenColumns}
      labelOf={columnLabelOf}
      onCalculations={(calculations) => pick({ calculations })}
    />
  );
  useDirty(tile, onDirty);
  const chartType = isEmptyQuery(query) ? null : tile.chart.type;

  return (
    <form
      ref={formRef}
      id={id}
      aria-label={initial ? "Edit tile" : "Add tile"}
      // Fills the dialog, which keeps one size: the columns scroll, so nothing moves as the tile changes.
      className="@container flex min-h-0 min-w-0 flex-1 flex-col gap-4"
      // Enter in a field confirms that field, not the tile: the browser would
      // submit the form and save half an edit. Only "Save tile" saves.
      onKeyDown={(event) => {
        const target = event.target;
        if (
          event.key === "Enter" &&
          target instanceof HTMLInputElement &&
          event.currentTarget.contains(target) &&
          !["submit", "button", "checkbox", "radio"].includes(target.type)
        ) {
          event.preventDefault();
          target.blur();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (!canSave) return;
        void save(() => onSave(tile));
      }}
    >
      <MissingNotice
        dataset={catalog ? null : draft.dataset || null}
        missing={missing}
        onDropFilters={
          missingFilters.length
            ? () =>
                setDraft((current) => ({
                  ...current,
                  filters: current.filters.filter((filter) => !missingFilters.includes(filter)),
                }))
            : undefined
        }
      />
      {/* -mx-2/px-2 and -ml-2/pl-2: room for the title field, which sits 8px left so its
          text lines up with the tabs; a scrolling box would clip its border otherwise. */}
      <div className={cn(EDITOR_GRID, "-mx-2 px-2", pane ? EDITOR_PANE_COLUMNS : EDITOR_COLUMNS)}>
        {pane ? (
          <FieldPane
            dataset={picksDataset ? datasetSelect : null}
            sections={[
              {
                title: "Measures",
                groups: measureGroups,
                entriesOf: measureEntries,
                onPick: (name) => pick({ measures: [...draft.measures, name] }),
                disabledReason: full(measuresPicked),
                missing: [...new Set([...draft.measures, ...draft.filtered.map((e) => e.measure)])]
                  .filter((name) => missing.includes(name))
                  .map((name) => ({
                    name,
                    label: name,
                    onRemove: () =>
                      pick({
                        measures: without(draft.measures, name),
                        filtered: draft.filtered.filter((entry) => entry.measure !== name),
                      }),
                  })),
                made: calculationControls,
                action: { label: "Ratio of two measures", reason: ratioBlocked, onSelect: ratio },
              },
              {
                title: "Group by",
                groups: dimensionGroups,
                entriesOf: (name) =>
                  draft.dimensions.includes(name)
                    ? [
                        {
                          name,
                          label: labelOf(name),
                          onRemove: () => pick({ dimensions: without(draft.dimensions, name) }),
                        },
                      ]
                    : name === groupedTime && timeDimensions.has(name)
                      ? [
                          {
                            name,
                            label: labelOf(name),
                            note: `By ${draft.by}`,
                            onRemove: () => pick({ by: null, timeKey: null }),
                          },
                        ]
                      : [],
                onPick: pickGroup,
                missing: draft.dimensions
                  .filter((name) => missing.includes(name))
                  .map((name) => ({
                    name,
                    label: name,
                    onRemove: () => pick({ dimensions: without(draft.dimensions, name) }),
                  })),
                // A grain groups by time already: a date dimension would split every period.
                hidden: new Set(
                  draft.by ? [...timeDimensions].filter((name) => name !== groupedTime) : [],
                ),
                disabledReason: full(draft.dimensions),
              },
            ]}
          />
        ) : null}
        <div className={cn(EDITOR_CONTROLS, "-ml-2 pl-2")}>
          <TileTitleField
            title={draft.title}
            suggested={suggestedTitle(draft, catalog) || UNTITLED_TILE}
            hidden={draft.hideTitle}
            onTitle={(title) => setDraft({ ...draft, title })}
            onHidden={(hideTitle) => setDraft({ ...draft, hideTitle })}
          />
          <Tabs value={tab} onValueChange={(value) => setTab(value as TileEditorTab)}>
            <TabsList>
              {(pane ? (["filters", "data"] as const) : (["data", "filters"] as const)).map(
                (name) => (
                  <TabsTrigger key={name} value={name}>
                    {name === "data" ? "Data" : `Filters${filterChips ? ` (${filterChips})` : ""}`}
                  </TabsTrigger>
                ),
              )}
              <TabsTrigger value="display">Display</TabsTrigger>
            </TabsList>
            <TabsContent value="data" className="mt-3 space-y-3">
              <div className="space-y-2">
                {pane ? null : (
                  <>
                    {picksDataset ? (
                      <SentenceRow word="From" label="Dataset">
                        {datasetSelect}
                      </SentenceRow>
                    ) : null}
                    <SentenceRow word="Show" label="Measures">
                      {chips(
                        draft.measures,
                        (name) => pick({ measures: without(draft.measures, name) }),
                        canFilterMeasures ? filterMeasure : undefined,
                        measureOptionsFor,
                      )}
                      {calculationControls}
                      <FieldAdder
                        noun="Measure"
                        groups={measureGroups}
                        hidden={new Set(draft.measures)}
                        disabledReason={full(measuresPicked)}
                        onPick={(name) => pick({ measures: [...draft.measures, name] })}
                        actions={[
                          { label: "Ratio of two measures", reason: ratioBlocked, onSelect: ratio },
                        ]}
                      />
                    </SentenceRow>
                    {draft.filtered.map((entry) => (
                      <SentenceRow
                        key={entry.name}
                        word="and"
                        label={`Filtered ${labelOf(entry.measure)}`}
                      >
                        <FieldChip
                          label={
                            missing.includes(entry.measure) ? entry.measure : labelOf(entry.measure)
                          }
                          title={entry.measure}
                          missing={missing.includes(entry.measure)}
                          options={measureOptionsFor(entry.name)}
                          onRemove={() => changeFiltered(entry, null)}
                        />
                        <span className="text-base text-muted-foreground">where</span>
                        <FilterConditions
                          catalog={filterCatalog}
                          filters={entry.where}
                          // The chips make field/operator/value comparisons, which a measure's filter takes.
                          onFilters={(where) => changeFiltered(entry, where as TileFilter[])}
                          loadValues={loadValues}
                          label={`Conditions on ${labelOf(entry.measure)}`}
                        />
                      </SentenceRow>
                    ))}
                    <SentenceRow word="by" label="Group by">
                      {chips(draft.dimensions, (name) =>
                        pick({ dimensions: without(draft.dimensions, name) }),
                      )}
                      <FieldAdder
                        noun="Group"
                        groups={dimensionGroups}
                        // A grain groups by time already: a date dimension would split every period.
                        hidden={new Set([...draft.dimensions, ...(draft.by ? timeDimensions : [])])}
                        disabledReason={full(draft.dimensions)}
                        onPick={pickGroup}
                      />
                    </SentenceRow>
                  </>
                )}
                {catalog?.timeField || draft.by ? (
                  <SentenceRow word={pane ? "Time" : "over"} label="Time" named={pane}>
                    <GrainPicker
                      grain={draft.by}
                      onGrain={(by) =>
                        pick({
                          by,
                          dimensions: by
                            ? draft.dimensions.filter((name) => !timeDimensions.has(name))
                            : draft.dimensions,
                          // Windows and shifts keep to units the new grain counts in.
                          ...(by
                            ? { calculations: fitCalculationsToGrain(draft.calculations, by) }
                            : {}),
                        })
                      }
                    />
                  </SentenceRow>
                ) : null}
                <SentenceRow word={pane ? "Limit to" : "keep"} label="Top N" named={pane}>
                  <TopControls
                    draft={draft}
                    fields={catalog}
                    query={query}
                    labelOf={(name) => draft.chart.labels?.[name] ?? labelOf(name)}
                    onChange={changeResult}
                  />
                </SentenceRow>
                <SentenceRow
                  word={pane ? "Only where" : "only"}
                  label="Conditions on results"
                  named={pane}
                >
                  <HavingControls
                    draft={draft}
                    labelOf={(name) => draft.chart.labels?.[name] ?? labelOf(name)}
                    onHaving={(having) => changeResult({ having })}
                  />
                </SentenceRow>
                <SentenceRow word={pane ? "Chart" : "as"} label="Chart" named={pane}>
                  <ChartTypePicker
                    choices={chartChoices(query)}
                    current={chartType}
                    onPick={(type) => setDraft({ ...draft, chartType: type })}
                  />
                  {chartType ? (
                    <span className="text-base text-muted-foreground">
                      {CHART_TYPE_META[chartType].label}
                    </span>
                  ) : null}
                </SentenceRow>
              </div>
              {chartType ? (
                <EncodingControls
                  chart={tile.chart}
                  query={query}
                  look={draft.chart}
                  onLook={(look) => setDraft((current) => ({ ...current, chart: look }))}
                  labelOf={(name) => draft.chart.labels?.[name] ?? labelOf(name)}
                  preview={preview}
                />
              ) : null}
              <MoreOptions
                sortFields={
                  sortsRows
                    ? [
                        ...measureColumns(draft),
                        ...draft.dimensions,
                        ...(draft.by ? ["period"] : []),
                      ]
                        .filter((name) => !missing.includes(name))
                        .map((name) => ({ name, label: labelOf(name) }))
                    : null
                }
                sort={draft.orderBy[0] ?? null}
                onSort={(sort) =>
                  setDraft({
                    ...draft,
                    orderBy: sort
                      ? [
                          sort,
                          ...draft.orderBy.slice(1).filter((order) => order.field !== sort.field),
                        ]
                      : [],
                  })
                }
                limit={limitText}
                limitError={limit.error}
                onLimit={(text) => {
                  setLimitText(text);
                  const parsed = parseLimit(text);
                  if (!parsed.error) setDraft({ ...draft, limit: parsed.value });
                }}
                summaries={timeSummaries(draft, catalog?.timeKeys)}
              >
                {showsTimeOptions(draft) ? (
                  <TimeOptions
                    draft={draft}
                    timeKeys={catalog?.timeKeys}
                    zone={zoneText}
                    onZone={(text) => {
                      setZoneText(text);
                      const parsed = parseTimezone(text);
                      if (!parsed.error) setDraft({ ...draft, timezone: parsed.value });
                    }}
                    onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
                  />
                ) : null}
              </MoreOptions>
            </TabsContent>
            <TabsContent value="filters" className="mt-3 space-y-3">
              {catalog?.segments?.length || draft.segments.length ? (
                <OptionSection
                  title="Segments"
                  info="Named sets of rows the data model defines, e.g. enterprise customers. The tile shows only rows in every segment picked, with its filters."
                >
                  <SegmentPicker
                    segments={catalog?.segments ?? []}
                    picked={draft.segments}
                    missing={missing}
                    onSegments={(segments) => setDraft((current) => ({ ...current, segments }))}
                  />
                </OptionSection>
              ) : null}
              <TileFiltersEditor
                catalog={filterCatalog}
                filters={draft.filters}
                onFilters={(filters) => setDraft((current) => ({ ...current, filters }))}
                loadValues={loadValues}
                ignoreFilters={draft.ignoreFilters}
                dashboard={dashboardFilters}
                ignoreDateRange={draft.ignoreDateRange}
                onScope={(ignoreFilters, ignoreDateRange) =>
                  setDraft((current) => ({ ...current, ignoreFilters, ignoreDateRange }))
                }
                ignoreDashboardFilters={draft.ignoreDashboardFilters}
                // Ignoring every dashboard filter covers any one it ignored before.
                onIgnoreDashboardFilters={(ignore) =>
                  setDraft((current) => ({
                    ...current,
                    ignoreDashboardFilters: ignore,
                    ...(ignore ? { ignoreFilters: [], ignoreDateRange: false } : {}),
                  }))
                }
                timeKeys={catalog?.timeKeys?.map((key) => key.name)}
                timezone={draft.timezone}
              />
            </TabsContent>
            <TabsContent value="display" className="mt-3">
              {isEmptyQuery(query) ? (
                <p className="text-base text-muted-foreground">Pick a field first.</p>
              ) : (
                <TileDisplayOptions
                  chart={tile.chart}
                  defaults={defaults}
                  preview={preview}
                  look={draft.chart}
                  onLook={(look) => setDraft((current) => ({ ...current, chart: look }))}
                  fieldLabels={fieldLabels}
                  modelFormats={modelFormats}
                  seriesNames={seriesNames(drawn, previewRows, draft.by ?? undefined)}
                  queryFields={[...resultFields(draft), ...measureColumns(draft)].filter(
                    (field, index, all) => all.indexOf(field) === index,
                  )}
                />
              )}
            </TabsContent>
          </Tabs>
        </div>
        <div className={EDITOR_PREVIEW}>
          <TilePreview
            tile={{ id: "preview", ...tile, chart: drawn }}
            source={source}
            defaults={defaults}
            blocked={blocked}
            fields={fields}
            onRows={setPreviewRows}
            view={dashboardFilters?.view}
            filters={filterCatalog}
          />
        </div>
      </div>
      <EditorActions
        slot={actionsSlot}
        formId={id}
        onCancel={onCancel}
        saveLabel={saveLabel ?? (initial ? "Save tile" : "Add tile")}
        blocked={saveBlocked}
        disabled={!canSave}
        saving={saving}
        error={saveError}
      />
    </form>
  );
}

/**
 * Builds or changes a tile directly: a query that reads as a
 * sentence (show measures by groups over a time grain, as a chart), with sort
 * and limit folded away, and a live preview. Only the live contract's
 * member-queryable fields can be picked, and the tile it saves is the
 * document chat would build.
 */
export function TileEditor({
  open,
  onOpenChange,
  fields,
  catalog = [],
  initial,
  initialTab,
  defaults,
  dashboardFilters,
  title,
  saveLabel,
  source,
  onSave,
  onSaveAsMeasure,
  fieldPane = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fields: readonly DashboardDatasetFields[];
  /** The filters each dataset offers, for the tile's own filters. */
  catalog?: readonly DashboardDatasetFilters[];
  /** Which tab opens first, e.g. Filters from a tile's menu; by default the layout's own first. */
  initialTab?: TileEditorTab;
  /** The dashboard's display defaults, so the preview reads like the grid. */
  defaults?: ChartDisplay;
  /** The dashboard's filters as the viewer sees them, for the Filters tab. */
  dashboardFilters?: DashboardFiltersInView;
  /** The dialog's name, e.g. "Edit chart" for a chat answer; "Edit tile" or "Add tile" by default. */
  title?: string;
  /** The save button's name, e.g. "Apply" when changing a chat answer. */
  saveLabel?: string;
  /** The tile being edited; absent for a new tile. */
  initial?: AnalysisTile;
  /** Where the preview's rows come from; the server's tile preview on Published by default. */
  source?: AnswerSource;
  /** Resolves false when it didn't save, which keeps the editor open. */
  onSave: (tile: DashboardTileContent) => void | Promise<unknown>;
  /** Saves a filtered measure or a ratio into the host's model; not offered when absent. */
  onSaveAsMeasure?: (request: SaveAsMeasureRequest) => void;
  /** Lists the dataset's fields beside the editor, in a dialog wide enough to hold them. */
  fieldPane?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        // One size whatever the tile: the dialog never jumps as its content changes.
        className={cn(
          "flex h-[min(88vh,820px)] max-w-5xl flex-col overflow-hidden p-5 sm:p-6",
          fieldPane && "max-w-7xl",
        )}
        // The dialog itself takes focus, not the title, which would select a saved one.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        <DialogHeader className="space-y-0.5">
          <DialogTitle className="text-lg">
            {title ?? (initial ? "Edit tile" : "Add tile")}
          </DialogTitle>
          {/* For screen readers: the dialog's purpose, not shown. */}
          <DialogDescription className="sr-only">
            Fields come from Published. The tile reruns its query for each viewer, with its own
            filters and the dashboard&apos;s.
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <TileEditorForm
            fields={fields}
            catalog={catalog}
            initial={initial}
            {...(initialTab ? { initialTab } : {})}
            defaults={defaults}
            dashboardFilters={dashboardFilters}
            saveLabel={saveLabel}
            source={source}
            {...(onSaveAsMeasure ? { onSaveAsMeasure } : {})}
            fieldPane={fieldPane}
            onSave={async (tile) => {
              const saved = await onSave(tile);
              // The editor stays open with what was picked when the save fails.
              if (saved !== false) onOpenChange(false);
              return saved;
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
