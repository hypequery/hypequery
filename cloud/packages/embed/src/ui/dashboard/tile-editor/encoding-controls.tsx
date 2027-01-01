"use client";

import {
  axisFields,
  CHART_KINDS,
  drawsSeparately,
  linesOf,
  measureGroups,
  offers,
  rightAxisOf,
  stackOf,
  type QueryShape,
  type Row,
} from "../../index";
import { runsOverTime } from "../../charts/data";
import type { ChartSpec } from "../lib/document";
import type { ChartLook } from "./tile-draft";
import { compact, OptionRow, Segmented, SelectOption } from "./option-controls";

/**
 * How the query's fields lay out on the chart. Every control comes
 * from the chart's kind (`charts/kinds.ts`): the field roles it names (along,
 * split by, rows, slices…), and the layout options it offers (stacking,
 * orientation, bar-or-line per measure, a right axis).
 */
export function EncodingControls({
  chart,
  query,
  look,
  onLook,
  labelOf,
  preview,
}: {
  /** The chart as it will draw. */
  chart: ChartSpec;
  /**
   * The chart as the preview draws it (with the model's formats) and its rows,
   * so each control shows how it draws now.
   */
  preview: { readonly chart: ChartSpec; readonly rows: readonly Row[] | null };
  query: QueryShape;
  look: ChartLook;
  onLook: (look: ChartLook) => void;
  labelOf: (field: string) => string;
}) {
  const { type } = chart;
  const { encoding } = CHART_KINDS[type];
  const axes = axisFields(query);
  const measures = chart.y ?? [];
  const set = (patch: Partial<ChartLook>) => onLook(compact({ ...look, ...patch }) ?? {});
  const fieldOptions = (fields: readonly string[]) =>
    fields.map((field) => ({ value: field, label: labelOf(field) }));

  const layout =
    CHART_KINDS[type].family === "cartesian" &&
    type !== "combo" &&
    !chart.series &&
    stackOf(chart) === "none" &&
    measureGroups(chart).length > 1;
  const overTime = runsOverTime(chart, preview.rows ?? []);
  const separate = layout && drawsSeparately(preview.chart, preview.rows ?? []);
  const rows = {
    // One field has nowhere else to go.
    axis: encoding.axis !== null && axes.length > 1,
    split: encoding.split !== null && axes.length > 1,
    // Stacking needs something to stack: a split, or several measures.
    stacking: offers(type, "stacking") && (axes.length > 1 || measures.length > 1),
    // Time always runs left to right, and only time has points for a line to join.
    orientation: offers(type, "orientation") && !overTime,
    mix: offers(type, "mix") && overTime,
    // Charts drawn apart each have an axis of their own, so there is no second one to read.
    rightAxis: offers(type, "right-axis") && measures.length > 1 && !separate,
    // Several measures on a cartesian chart with no split or stacking: one chart, or one each.
    layout,
  };
  if (!Object.values(rows).some(Boolean)) return null;
  const lines = new Set(linesOf(chart));
  // With the preview's rows: a measure on another scale takes the right axis by itself.
  const right = new Set(rightAxisOf(preview.chart, preview.rows ?? []));
  const toggle = (current: ReadonlySet<string>, measure: string, on: boolean) =>
    measures.filter((item) => (item === measure ? on : current.has(item)));

  return (
    <div className="space-y-2 rounded-lg border border-border p-2.5">
      {rows.axis ? (
        <OptionRow label={encoding.axis!}>
          <SelectOption
            label={encoding.axis!}
            value={chart.x}
            autoLabel={null}
            options={fieldOptions(axes)}
            onChange={(x) => {
              // Taking the split's field swaps the two.
              const series = x === chart.series ? chart.x : chart.series;
              set({ ...(x ? { x } : {}), ...(series ? { series } : {}) });
            }}
          />
        </OptionRow>
      ) : null}
      {rows.split ? (
        <OptionRow label={encoding.split!}>
          <SelectOption
            label={encoding.split!}
            value={chart.series}
            autoLabel={null}
            options={fieldOptions(axes.filter((field) => field !== chart.x))}
            onChange={(series) => set(series ? { series } : {})}
          />
        </OptionRow>
      ) : null}
      {rows.stacking ? (
        <OptionRow label="Stacking">
          <Segmented
            label="Stacking"
            value={stackOf(chart)}
            options={[
              { value: "none", label: "Side by side" },
              { value: "stacked", label: "Stacked" },
              { value: "percent", label: "100%" },
            ]}
            onChange={(stack) => set({ stack })}
          />
        </OptionRow>
      ) : null}
      {rows.layout ? (
        <OptionRow label="Measures">
          <Segmented
            label="Draw measures"
            value={separate ? "small-multiples" : "overlay"}
            options={[
              { value: "overlay", label: "Same chart" },
              { value: "small-multiples", label: "Separate charts" },
            ]}
            onChange={(layout) => set({ layout })}
          />
        </OptionRow>
      ) : null}
      {rows.orientation ? (
        <OptionRow label="Direction">
          <Segmented
            label="Bar direction"
            value={chart.orientation}
            options={[
              { value: undefined, label: "Auto" },
              { value: "vertical", label: "Vertical" },
              { value: "horizontal", label: "Horizontal" },
            ]}
            onChange={(orientation) => set({ orientation })}
          />
        </OptionRow>
      ) : null}
      {rows.mix || rows.rightAxis
        ? measures.map((measure) => (
            <OptionRow key={measure} label={labelOf(measure)}>
              {rows.mix ? (
                <Segmented
                  label={`Draw ${labelOf(measure)} as`}
                  value={lines.has(measure) ? "line" : "bar"}
                  options={[
                    { value: "bar", label: "Bar" },
                    { value: "line", label: "Line" },
                  ]}
                  onChange={(kind) => set({ lines: toggle(lines, measure, kind === "line") })}
                />
              ) : null}
              {rows.rightAxis ? (
                <Segmented
                  label={`${labelOf(measure)} axis`}
                  value={right.has(measure) ? "right" : "left"}
                  options={[
                    { value: "left", label: "Left axis" },
                    { value: "right", label: "Right axis" },
                  ]}
                  onChange={(side) => set({ rightAxis: toggle(right, measure, side === "right") })}
                />
              ) : null}
            </OptionRow>
          ))
        : null}
    </div>
  );
}
