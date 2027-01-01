"use client";

import { useState } from "react";
import {
  budgetOf,
  CHART_KINDS,
  defaultPageSize,
  offers,
  rightAxisOf,
  seriesColor,
  stackOf,
  type ChartOption,
  type Row,
} from "../../index";
import { Button } from "../../button";
import type { StackMode } from "../../charts/cartesian-layout";
import { runsOverTime } from "../../charts/data";
import { InfoTip } from "../../info-tip";
import { Input } from "../../input";
import type { ChartDisplay, ChartSpec, TableOptions, ValueFormat } from "../lib/document";
import { displayOver } from "../lib/chart-labels";
import { DASHBOARD_PALETTES, PALETTE_KEYS } from "../lib/theme";
import type { ChartLook } from "./tile-draft";
import {
  CheckOption,
  ColorOption,
  compact,
  entries,
  NumberOption,
  OptionRow,
  OptionSection,
  Segmented,
  SelectOption,
  TextOption,
} from "./option-controls";
import { ReferenceLinesOption } from "./reference-lines-option";

/**
 * How a chart looks: legend, axes, grid, lines, labels, colours,
 * number formats and field names, and a table's options. The same form sets
 * a dashboard's defaults (with no chart), where only the shared options show.
 */

type ChartType = ChartSpec["type"];
/** Whether a section shows: always for a dashboard's defaults (no type), else as the type offers it. */
const shows = (type: ChartType | null, option: ChartOption) =>
  type === null || offers(type, option);

const CURRENCIES = [
  "USD",
  "EUR",
  "GBP",
  "JPY",
  "CAD",
  "AUD",
  "CHF",
  "CNY",
  "INR",
  "BRL",
  "SEK",
  "NZD",
];

/** The options every chart shares, for a tile or as a dashboard's defaults. */
export function DisplayOptionsForm({
  type,
  display = {},
  inherited = {},
  onDisplay,
  hasRightAxis = false,
  overTime = false,
  stack = "none",
}: {
  /** The chart's type; null when setting a dashboard's defaults. */
  type: ChartType | null;
  display: ChartDisplay | undefined;
  /** The dashboard's defaults, for a tile: what it draws with where it sets nothing. */
  inherited?: ChartDisplay | undefined;
  onDisplay: (display: ChartDisplay | undefined) => void;
  hasRightAxis?: boolean;
  /** Its axis is time: periods run in order, so there are no categories to sort or cut. */
  overTime?: boolean;
  /** How it stacks: a stack can't be drawn on a log scale, and a 100% one always runs 0 to 100%. */
  stack?: StackMode;
}) {
  // What the chart draws with. An option is stored only where it differs from what it would
  // be unset, so going back to "Solid" under a dashboard of dashed grids is stored, and holds.
  const shown = displayOver(inherited, display);
  const set = <K extends keyof ChartDisplay>(key: K, value: ChartDisplay[K]) =>
    onDisplay(compact({ ...display, [key]: value }));
  const axis = (key: "xAxis" | "yAxis" | "y2Axis", patch: NonNullable<ChartDisplay["xAxis"]>) =>
    set(key, compact({ ...display[key], ...patch }));
  /** An option's value and change, `normal` being how the chart draws when nothing sets it. */
  const choice = <K extends keyof ChartDisplay>(key: K, normal: NonNullable<ChartDisplay[K]>) => ({
    value: shown[key] ?? normal,
    onChange: (value: ChartDisplay[K]) =>
      set(key, value === (inherited[key] ?? normal) ? undefined : value),
  });
  const showsAxis = (key: "xAxis" | "yAxis" | "y2Axis") => ({
    checked: shown[key]?.show !== false,
    onChange: (show: boolean) =>
      axis(key, { show: show === (inherited[key]?.show !== false) ? undefined : show }),
  });
  const any = type === null;
  const categories = shows(type, "categories") && !overTime;
  // A line joins points in time: across categories, a combo's lines are bars.
  const lines = shows(type, "lines") && (type !== "combo" || overTime);
  return (
    <div className="space-y-3">
      {shows(type, "legend") ? (
        <OptionSection title="Legend">
          <OptionRow label="Position">
            <Segmented
              label="Legend position"
              {...choice("legend", "auto")}
              options={[
                { value: "auto", label: "Auto" },
                { value: "top", label: "Top" },
                { value: "bottom", label: "Bottom" },
                { value: "right", label: "Right" },
                { value: "none", label: "Off" },
              ]}
            />
          </OptionRow>
        </OptionSection>
      ) : null}
      {shows(type, "axes") ? (
        <OptionSection title="Axes">
          <OptionRow label="Category axis">
            <CheckOption label="Show" {...showsAxis("xAxis")} />
            {any ? null : (
              <TextOption
                label="Category axis title"
                placeholder="Title"
                value={display.xAxis?.title}
                onChange={(title) => axis("xAxis", { title })}
              />
            )}
          </OptionRow>
          <OptionRow label="Value axis">
            <CheckOption label="Show" {...showsAxis("yAxis")} />
            {any ? null : (
              <TextOption
                label="Value axis title"
                placeholder="Title"
                value={display.yAxis?.title}
                onChange={(title) => axis("yAxis", { title })}
              />
            )}
          </OptionRow>
          {any ? null : (
            // The axis's range and scale on their own line under it, rather than wrapping.
            <OptionRow label="">
              <NumberOption
                label="Value axis minimum"
                placeholder="Min"
                disabled={stack === "percent"}
                value={display.yAxis?.min}
                onChange={(min) => axis("yAxis", { min })}
              />
              <NumberOption
                label="Value axis maximum"
                placeholder="Max"
                disabled={stack === "percent"}
                value={display.yAxis?.max}
                onChange={(max) => axis("yAxis", { max })}
              />
              <CheckOption
                label="Log scale"
                disabled={stack !== "none"}
                checked={stack === "none" && shown.yAxis?.scale === "log"}
                onChange={(log) => axis("yAxis", { scale: log ? "log" : undefined })}
              />
              {stack === "none" ? null : (
                <InfoTip about="the value axis">
                  {stack === "percent"
                    ? "A 100% stack always runs from 0 to 100%."
                    : "Stacked values can't be drawn on a log scale."}
                </InfoTip>
              )}
            </OptionRow>
          )}
          {hasRightAxis ? (
            <OptionRow label="Right axis">
              <CheckOption label="Show" {...showsAxis("y2Axis")} />
              <TextOption
                label="Right axis title"
                placeholder="Title"
                value={display.y2Axis?.title}
                onChange={(title) => axis("y2Axis", { title })}
              />
            </OptionRow>
          ) : null}
          <OptionRow label="Gridlines">
            <Segmented
              label="Gridlines"
              value={shown.grid}
              options={[
                // Nothing to go back to under a dashboard that sets it.
                ...(inherited.grid ? [] : [{ value: undefined, label: "Auto" }]),
                { value: "horizontal", label: "Horizontal" },
                { value: "vertical", label: "Vertical" },
                { value: "both", label: "Both" },
                { value: "none", label: "None" },
              ]}
              onChange={(value) => set("grid", value === inherited.grid ? undefined : value)}
            />
          </OptionRow>
          <OptionRow label="Grid style">
            <Segmented
              label="Grid style"
              {...choice("gridStyle", "solid")}
              options={[
                { value: "solid", label: "Solid" },
                { value: "dashed", label: "Dashed" },
                { value: "dotted", label: "Dotted" },
              ]}
            />
          </OptionRow>
        </OptionSection>
      ) : null}
      {lines ? (
        <OptionSection title="Lines">
          <OptionRow label="Shape">
            <Segmented
              label="Line shape"
              {...choice("curve", "smooth")}
              options={[
                { value: "smooth", label: "Smooth" },
                { value: "straight", label: "Straight" },
                { value: "step", label: "Step" },
              ]}
            />
          </OptionRow>
          <OptionRow label="Style">
            <Segmented
              label="Line style"
              {...choice("lineStyle", "solid")}
              options={[
                { value: "solid", label: "Solid" },
                { value: "dashed", label: "Dashed" },
                { value: "dotted", label: "Dotted" },
              ]}
            />
            <Segmented
              label="Line width"
              {...choice("lineWidth", 2)}
              options={[
                { value: 1, label: "Thin" },
                { value: 2, label: "Normal" },
                { value: 3, label: "Thick" },
                { value: 4, label: "Bold" },
              ]}
            />
          </OptionRow>
          <OptionRow label="Points">
            <Segmented
              label="Point markers"
              {...choice("markers", "auto")}
              options={[
                { value: "auto", label: "Auto" },
                { value: "on", label: "On" },
                { value: "off", label: "Off" },
              ]}
            />
          </OptionRow>
        </OptionSection>
      ) : null}
      {shows(type, "labels") || categories ? (
        <OptionSection title="Values">
          {shows(type, "labels") ? (
            <OptionRow label="Data labels">
              {type === "heatmap" ? (
                // Written in its cells by itself while there are few of them.
                <Segmented
                  label="Show values on the chart"
                  value={
                    shown.dataLabels === undefined ? undefined : shown.dataLabels ? "on" : "off"
                  }
                  options={[
                    ...(inherited.dataLabels === undefined
                      ? [{ value: undefined, label: "Auto" }]
                      : []),
                    { value: "on", label: "On" },
                    { value: "off", label: "Off" },
                  ]}
                  onChange={(value) => set("dataLabels", value && value === "on")}
                />
              ) : (
                <CheckOption
                  label="Show values on the chart"
                  checked={shown.dataLabels ?? false}
                  onChange={choice("dataLabels", false).onChange}
                />
              )}
            </OptionRow>
          ) : null}
          {categories ? (
            <OptionRow label="Categories">
              <SelectOption
                label="Category order"
                {...choice("order", "value-desc")}
                autoLabel={null}
                options={[
                  { value: "value-desc", label: "Largest first" },
                  { value: "value-asc", label: "Smallest first" },
                  { value: "label", label: "By name" },
                ]}
              />
              <NumberOption
                label="Categories shown"
                placeholder={`Top ${inherited.topN ?? (type && budgetOf(type).categories) ?? 15}`}
                integer
                min={1}
                max={50}
                value={display.topN}
                onChange={(value) => set("topN", value)}
              />
            </OptionRow>
          ) : null}
        </OptionSection>
      ) : null}
      {shows(type, "colors") ? (
        <OptionSection title="Palette">
          <OptionRow label="Colours">
            <SelectOption
              label="Palette"
              value={display.palette}
              autoLabel={inherited.palette ? "The dashboard's" : "The project's"}
              options={PALETTE_KEYS.map((key) => ({
                value: key,
                label: DASHBOARD_PALETTES[key].name,
              }))}
              onChange={(value) => set("palette", value)}
            />
            <span aria-hidden className="flex gap-0.5">
              {(shown.palette && shown.palette in DASHBOARD_PALETTES
                ? DASHBOARD_PALETTES[shown.palette as keyof typeof DASHBOARD_PALETTES].light
                : Array.from({ length: 8 }, (_, index) => seriesColor(index))
              ).map((color, index) => (
                <span key={index} className="size-3 rounded-[2px]" style={{ background: color }} />
              ))}
            </span>
          </OptionRow>
        </OptionSection>
      ) : null}
    </div>
  );
}

/** A measure's number format: its kind, currency, decimals and whether it reads short. */
function FormatOption({
  label,
  format,
  fallback,
  onFormat,
}: {
  label: string;
  format: ValueFormat | undefined;
  /** The data model's format, shown when the tile sets none. */
  fallback: ValueFormat | undefined;
  onFormat: (format: ValueFormat | undefined) => void;
}) {
  const current = format ?? fallback;
  const set = (patch: Partial<ValueFormat>) =>
    onFormat(compact({ kind: current?.kind ?? "number", ...current, ...patch } as ValueFormat));
  return (
    <OptionRow label={label}>
      <SelectOption
        label={`${label} format`}
        value={format?.kind}
        autoLabel={fallback ? `Model (${fallback.kind})` : "Automatic"}
        options={[
          { value: "number", label: "Number" },
          { value: "currency", label: "Currency" },
          { value: "percent", label: "Percent" },
        ]}
        onChange={(kind) =>
          kind
            ? set({
                kind,
                ...(kind === "currency" ? { currency: current?.currency ?? "USD" } : {}),
              })
            : onFormat(undefined)
        }
      />
      {current?.kind === "currency" ? (
        <SelectOption
          label={`${label} currency`}
          value={current.currency}
          autoLabel={null}
          options={[...new Set([current.currency ?? "USD", ...CURRENCIES])].map((code) => ({
            value: code,
            label: code,
          }))}
          onChange={(currency) => set({ currency })}
        />
      ) : null}
      <NumberOption
        label={`${label} decimals`}
        placeholder="Decimals"
        integer
        min={0}
        max={6}
        value={current?.decimals}
        onChange={(decimals) => set({ decimals })}
      />
      <CheckOption
        label="Short (1.2M)"
        checked={Boolean(current?.compact)}
        onChange={(on) => set({ compact: on || undefined })}
      />
    </OptionRow>
  );
}

export function TableOptionsForm({
  type,
  table = {},
  onTable,
  columns = [],
}: {
  type: ChartType;
  table: TableOptions | undefined;
  onTable: (table: TableOptions | undefined) => void;
  /** The table's columns, for its default sort. */
  columns?: readonly { readonly value: string; readonly label: string }[];
}) {
  const set = <K extends keyof TableOptions>(key: K, value: TableOptions[K]) =>
    onTable(compact({ ...table, [key]: value }));
  return (
    <OptionSection title={type === "pivot" ? "Pivot table" : "Table"}>
      <OptionRow label="Totals">
        <Segmented
          label="Totals"
          value={table.totals}
          options={[
            { value: undefined, label: "Off" },
            { value: "top", label: "Top" },
            { value: "bottom", label: "Bottom" },
          ]}
          onChange={(value) => set("totals", value)}
        />
      </OptionRow>
      <OptionRow label="Borders">
        <Segmented
          label="Borders"
          value={table.border}
          options={[
            { value: undefined, label: type === "pivot" ? "Grid" : "Rows" },
            ...(type === "pivot"
              ? [{ value: "rows" as const, label: "Rows" }]
              : [{ value: "grid" as const, label: "Grid" }]),
            { value: "none", label: "None" },
          ]}
          onChange={(value) => set("border", value)}
        />
      </OptionRow>
      {type === "table" ? (
        <OptionRow label="Frozen columns">
          <Segmented
            label="Frozen columns"
            value={table.frozen}
            options={[
              { value: undefined, label: "None" },
              { value: 1, label: "1" },
              { value: 2, label: "2" },
              { value: 3, label: "3" },
            ]}
            onChange={(value) => set("frozen", value)}
          />
        </OptionRow>
      ) : null}
      <OptionRow label="Rows per page">
        <Segmented
          label="Rows per page"
          value={table.pageSize}
          options={[
            // The default first, then the other of 10 and 25.
            { value: undefined, label: String(defaultPageSize(type)) },
            ...([10, 25] as const)
              .filter((size) => size !== defaultPageSize(type))
              .map((size) => ({ value: size, label: String(size) })),
            { value: 50, label: "50" },
            { value: 100, label: "100" },
          ]}
          onChange={(value) => set("pageSize", value)}
        />
      </OptionRow>
      <OptionRow label="Density">
        <Segmented
          label="Density"
          value={table.density}
          options={[
            { value: undefined, label: "Normal" },
            { value: "compact", label: "Compact" },
          ]}
          onChange={(value) => set("density", value)}
        />
      </OptionRow>
      {type === "table" && columns.length ? (
        <OptionRow label="Default sort">
          <SelectOption
            label="Default sort"
            value={table.sort?.field}
            autoLabel="As the query returns"
            options={columns}
            onChange={(field) =>
              set("sort", field ? { field, direction: table.sort?.direction ?? "desc" } : undefined)
            }
          />
          {table.sort ? (
            <Segmented
              label="Sort direction"
              value={table.sort.direction}
              options={[
                { value: "desc", label: "Descending" },
                { value: "asc", label: "Ascending" },
              ]}
              onChange={(direction) =>
                table.sort &&
                set("sort", { field: table.sort.field, direction: direction ?? "desc" })
              }
            />
          ) : null}
        </OptionRow>
      ) : null}
      {table.widths ? (
        <OptionRow label="Column widths">
          <span className="text-muted-foreground">Saved from dragging</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-base"
            onClick={() => onTable(compact({ ...table, widths: undefined }))}
          >
            Reset
          </Button>
        </OptionRow>
      ) : null}
      {type === "table" ? (
        <p className="text-xs text-muted-foreground">
          Viewers can click a column header to sort it for themselves. Drag a column&apos;s edge to
          resize it; the tile keeps the width.
        </p>
      ) : null}
    </OptionSection>
  );
}

/**
 * What a series is called on the chart, starting from what it's called now:
 * cleared, or set back to the model's name, it goes back to the model's.
 */
function SeriesName({
  model,
  value,
  onChange,
}: {
  /** The data model's name for it. */
  model: string;
  value: string | undefined;
  onChange: (value: string | undefined) => void;
}) {
  const [text, setText] = useState(value ?? model);
  return (
    <Input
      aria-label={`${model} shown as`}
      className="h-7 min-w-0 px-2 text-base"
      maxLength={120}
      placeholder={model}
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        const name = event.target.value.trim();
        onChange(name && name !== model ? event.target.value : undefined);
      }}
    />
  );
}

/**
 * The tile editor's Display tab: names and number formats for its fields,
 * colours for its series, the shared display options and a table's.
 */
export function TileDisplayOptions({
  chart,
  look,
  onLook,
  fieldLabels,
  modelFormats,
  seriesNames,
  queryFields = [],
  defaults,
  preview,
}: {
  /** The chart as it will draw, for its type, measures and series. */
  chart: ChartSpec;
  /** The dashboard's display options, which hold where the tile sets none. */
  defaults?: ChartDisplay | undefined;
  /** The chart as the preview draws it, with its rows: whether it has a right axis. */
  preview: { readonly chart: ChartSpec; readonly rows: readonly Row[] | null };
  look: ChartLook;
  onLook: (look: ChartLook) => void;
  /** Each field's label in the data model. */
  fieldLabels: Readonly<Record<string, string>>;
  /** Each measure's format in the data model. */
  modelFormats: Readonly<Record<string, ValueFormat>>;
  /** The series the preview drew, for pinning colours. */
  seriesNames: readonly string[];
  /** The query's columns in order (`period`, dimensions, measures), for a table's default sort. */
  queryFields?: readonly string[];
}) {
  const measures = chart.y ?? [];
  const fields = [
    ...new Set([
      ...(chart.x && chart.x !== "period" ? [chart.x] : []),
      ...(chart.series && chart.series !== "period" ? [chart.series] : []),
      ...measures,
    ]),
  ];
  const set = (patch: Partial<ChartLook>) => onLook(compact({ ...look, ...patch }) ?? {});
  const label = (field: string) => fieldLabels[field] ?? field;
  const formatFor = (measure: string, index: number) =>
    look.formats?.[measure] ?? (index === 0 ? look.format : undefined);
  const right = rightAxisOf(preview.chart, preview.rows ?? []);
  const colored = offers(chart.type, "colors");
  // A cartesian chart without a split draws one series per measure: those are named and
  // coloured in one place. Otherwise (a split, a pie's slices) the series are values.
  const measureSeries = colored && CHART_KINDS[chart.type].family === "cartesian" && !chart.series;
  const shownName = (measure: string) => look.labels?.[measure] ?? label(measure);
  const colorNames = seriesNames.length > 0 ? seriesNames : !colored ? [] : measures.map(shownName);
  // One series: its name shows only in the tooltip, so it is offered only when already changed.
  const single = measureSeries && measures.length === 1;
  const series = measureSeries
    ? measures.slice(0, 16).map((measure, index) => ({
        key: measure,
        model: label(measure),
        measure: single && !look.labels?.[measure] ? null : measure,
        color: seriesNames.length === measures.length ? seriesNames[index]! : shownName(measure),
      }))
    : (colored ? colorNames : [])
        .slice(0, 16)
        .map((name) => ({ key: name, model: name, measure: null, color: name }));
  const named = fields.filter((field) => !measureSeries || !measures.includes(field));
  const setColor = (name: string, color: string | undefined) =>
    set({
      display: compact({
        ...look.display,
        colors: entries({ ...look.display?.colors, [name]: color }),
      }),
    });
  return (
    <div className="space-y-3">
      {/* A table's own options lead: they're what a table is about. */}
      {offers(chart.type, "table") ? (
        <TableOptionsForm
          type={chart.type}
          table={look.table}
          onTable={(table) => set({ table })}
          columns={queryFields.map((field) => ({
            value: field,
            label: look.labels?.[field] ?? label(field),
          }))}
        />
      ) : null}
      {named.length ? (
        <OptionSection title="Rename fields">
          {named.map((field) => (
            <OptionRow key={field} label={label(field)}>
              <TextOption
                label={`Name for ${label(field)}`}
                placeholder={label(field)}
                maxLength={120}
                className="w-56"
                value={look.labels?.[field]}
                onChange={(name) => set({ labels: entries({ ...look.labels, [field]: name }) })}
              />
            </OptionRow>
          ))}
        </OptionSection>
      ) : null}
      {series.length ? (
        <OptionSection title="Series">
          <div
            data-slot="series-options"
            className="grid grid-cols-[minmax(0,7rem)_minmax(0,14rem)_auto] items-center gap-x-3 gap-y-1.5 text-base"
          >
            {series.some((entry) => entry.measure) ? (
              <>
                <span aria-hidden />
                <span className="text-xs text-muted-foreground">Shown as</span>
                <span aria-hidden />
              </>
            ) : null}
            {series.map((entry, index) => (
              <div key={entry.key} className="contents">
                <span className="truncate text-muted-foreground" title={entry.model}>
                  {entry.model}
                </span>
                {entry.measure ? (
                  <SeriesName
                    model={entry.model}
                    value={look.labels?.[entry.measure]}
                    onChange={(name) =>
                      set({ labels: entries({ ...look.labels, [entry.measure!]: name }) })
                    }
                  />
                ) : (
                  <span aria-hidden />
                )}
                {colored ? (
                  <ColorOption
                    label={`Colour for ${entry.model}`}
                    value={look.display?.colors?.[entry.color]}
                    fallback={seriesColor(index)}
                    onChange={(color) => setColor(entry.color, color)}
                  />
                ) : (
                  <span aria-hidden />
                )}
              </div>
            ))}
          </div>
        </OptionSection>
      ) : null}
      {measures.length ? (
        <OptionSection title="Numbers">
          {measures.map((measure, index) => (
            <FormatOption
              key={measure}
              label={look.labels?.[measure] ?? label(measure)}
              format={formatFor(measure, index)}
              fallback={modelFormats[measure]}
              onFormat={(format) => {
                const formats = entries({ ...look.formats, [measure]: format });
                // The chart's own `format` is its first measure's: keep the two in step.
                set({ formats, ...(index === 0 ? { format } : {}) });
              }}
            />
          ))}
        </OptionSection>
      ) : null}
      {CHART_KINDS[chart.type].options.length === 0 ||
      (CHART_KINDS[chart.type].options.length === 1 && offers(chart.type, "table")) ? null : (
        <DisplayOptionsForm
          type={chart.type}
          display={look.display}
          inherited={defaults}
          hasRightAxis={right.length > 0}
          overTime={runsOverTime(chart, preview.rows ?? [])}
          stack={stackOf(chart)}
          onDisplay={(display) => set({ display })}
        />
      )}
      {/* Only the cartesian view draws reference lines: line, area, bar, stacked bar and combo. */}
      {CHART_KINDS[chart.type].family === "cartesian" ? (
        <ReferenceLinesOption
          lines={look.referenceLines}
          columns={measures.map((measure) => ({ value: measure, label: shownName(measure) }))}
          percent={stackOf(chart) === "percent"}
          onLines={(referenceLines) => set({ referenceLines })}
        />
      ) : null}
    </div>
  );
}
