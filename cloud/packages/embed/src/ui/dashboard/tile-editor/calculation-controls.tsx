"use client";

import type { ReactNode } from "react";
import { RiCheckLine as Picked, RiCloseLine as Close } from "@remixicon/react";
import { IconButton } from "../../button";
import { Popover, PopoverContent, PopoverTrigger } from "../../popover";
import { cn } from "../../utils";
import { BESIDE_ROW_INNER } from "./field-chip";
import { calculationColumns, type QueryCalculation } from "../lib/calculations";
import {
  ROLLING_PRESETS,
  PAIR_OPS,
  TO_DATE_GRAINS,
  calculationInputs,
  choiceOf,
  comparable,
  inputsFor,
  maxWindowAmount,
  shiftUnits,
  toDateGrainsFor,
  windowUnits,
  type CalculationChoice,
  type MeasureShapes,
  type PairOp,
} from "./calculation-draft";
import { CheckOption, NumberOption, OptionRow, Segmented, SelectOption } from "./option-controls";
import { SaveAsMeasureButton, type SaveAsMeasureAction } from "./save-as-measure";
import type { TimeGrain } from "./tile-draft";

const GRAINS: readonly TimeGrain[] = ["minute", "hour", "day", "week", "month", "quarter", "year"];
const grainLabel = (grain: string, plural = false) =>
  `${grain.charAt(0).toUpperCase()}${grain.slice(1)}${plural ? "s" : ""}`;

const PAIR_LABELS: Record<PairOp, string> = {
  divide: "divided by",
  subtract: "minus",
  percentChange: "% change from",
};

type Props = {
  /** The draft's calculations, filtered measures aside. */
  readonly calculations: readonly QueryCalculation[];
  /** The picked measures, plain and filtered, a calculation may read. */
  readonly inputs: readonly string[];
  /** Picked measures from a related dataset, which no calculation may read. */
  readonly joined?: readonly string[];
  /** What a rank, share or total may partition by: the picked dimensions, and `period` with a grain. */
  readonly partitions: readonly string[];
  readonly by: TimeGrain | null;
  readonly timeField: boolean;
  /** How many calculations the query holds, filtered measures included. */
  readonly count: number;
  /** The whole tile is compared already (`TileDraft.compare`). */
  readonly compared: boolean;
  /** The entries the saved query keeps: the others wait for a grain or measure. */
  readonly held: ReadonlySet<string>;
  /** Names fields and columns of the tile have, which a new column must not take. */
  readonly taken: readonly string[];
  /** Fields Published lacks, which a calculation reading one names. */
  readonly missing: readonly string[];
  /** How a field or column reads. */
  readonly labelOf: (name: string) => string;
  readonly onCalculations: (calculations: QueryCalculation[]) => void;
  /** The picked measures' aggregations, so each calculation offers only measures Core takes for it. */
  readonly shapes?: MeasureShapes;
  /** How many conditions on results the tile has: time calculations can't follow one. */
  readonly conditions?: number;
  /** The tile caps its rows, which a time calculation's series can't be. */
  readonly limited?: boolean;
  /** The entries to show, by name: the rest are measures' own options. All when absent. */
  readonly only?: ReadonlySet<string>;
  /** The entry whose options are open; the host may open one it adds. */
  readonly editing: string | null;
  readonly onEditing: (name: string | null) => void;
  /** What a ratio may read beyond the picked measures: the dataset's own measures. */
  readonly ratioMeasures?: readonly string[];
  /** As rows of the field pane, opening beside it, rather than chips. */
  readonly rows?: boolean;
  /** "Save as a measure" for an entry the host's model can hold; none when null. */
  readonly saveAsMeasure?: (entry: QueryCalculation) => SaveAsMeasureAction | null;
};

/** How an entry reads on its chip: its column's label, or a compare's measures and period. */
function chipText(entry: QueryCalculation, labelOf: (name: string) => string) {
  if ("compare" in entry)
    return `${(entry.compare.measures ?? []).map(labelOf).join(", ")} vs ${
      entry.compare.to === "previousYear" ? "previous year" : "previous period"
    }`;
  const label = labelOf(entry.name);
  return label === entry.name && choiceOf(entry) === null ? `Formula ${entry.name}` : label;
}

/**
 * The calculations no measure's options hold: ratios from "+ Measure",
 * and what chat wrote (ranks, periods to date, earlier values, totals per
 * group, a second option on a measure), each a chip that opens to change it
 * and × to take it away.
 */
export function CalculationControls(props: Props) {
  const { calculations, held, by, missing, labelOf, onCalculations, only } = props;
  const { editing, onEditing: setEditing, rows = false } = props;
  const change = (name: string, next: QueryCalculation) =>
    onCalculations(calculations.map((entry) => (entry.name === name ? next : entry)));
  return (
    <>
      {calculations.map((entry, index) => {
        if (only && !only.has(entry.name)) return null;
        const label = chipText(entry, labelOf);
        const choice = choiceOf(entry);
        const timed = "shift" in entry || "window" in entry || "compare" in entry;
        const saving = props.saveAsMeasure?.(entry) ?? null;
        const lacking = calculationInputs(entry).filter((name) => missing.includes(name));
        const waiting = lacking.length
          ? `Reads ${lacking.join(", ")}, which is not on Published.`
          : held.has(entry.name)
            ? null
            : timed && !by
              ? "Not saved: needs a time grain."
              : "Not saved: reads a measure no longer picked.";
        return (
          <Popover
            key={entry.name}
            open={editing === entry.name}
            onOpenChange={(open) => setEditing(open ? entry.name : null)}
          >
            <span
              title={waiting ?? entry.name}
              className={cn(
                "text-base text-foreground",
                rows
                  ? "flex items-start gap-2 rounded-[5px] border border-transparent bg-accent-soft py-0.5 pl-2 pr-0.5 font-medium"
                  : "inline-flex h-7 max-w-full items-center gap-0.5 rounded-md border border-border bg-card pl-2 pr-0.5",
                waiting && "border-dashed text-muted-foreground",
                lacking.length && "border-destructive/50 text-destructive",
              )}
            >
              {rows ? <Picked aria-hidden className="mt-[5px] size-3.5 shrink-0" /> : null}
              {choice ? (
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    aria-label={`Change ${label}`}
                    className={cn(
                      "rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      rows ? "min-w-0 flex-1 break-words py-0.5" : "truncate",
                    )}
                  >
                    {label}
                  </button>
                </PopoverTrigger>
              ) : (
                <span className={rows ? "min-w-0 flex-1 break-words py-0.5" : "truncate"}>
                  {label}
                </span>
              )}
              <IconButton
                type="button"
                variant="ghost"
                tooltip={`Remove ${label}`}
                className="size-6 shrink-0 text-muted-foreground [&_svg]:size-3.5"
                onClick={() => {
                  if (editing === entry.name) setEditing(null);
                  onCalculations(calculations.filter((item) => item.name !== entry.name));
                }}
              >
                <Close aria-hidden />
              </IconButton>
            </span>
            {choice ? (
              <PopoverContent
                {...(rows ? BESIDE_ROW_INNER : { align: "start" })}
                aria-label={`Change ${label}`}
                className="w-[min(22rem,calc(100vw-2rem))] space-y-2 rounded-lg p-3"
              >
                {waiting ? <p className="text-base text-muted-foreground">{waiting}</p> : null}
                <CalculationForm
                  {...props}
                  entry={entry}
                  choice={choice}
                  index={index}
                  onChange={(next) => change(entry.name, next)}
                />
                {saving ? (
                  <SaveAsMeasureButton action={saving} onDone={() => setEditing(null)} />
                ) : null}
              </PopoverContent>
            ) : null}
          </Popover>
        );
      })}
    </>
  );
}

/** The options of one calculation, by its choice. */
function CalculationForm({
  entry,
  choice,
  index,
  calculations,
  inputs: picked,
  shapes,
  by,
  partitions,
  labelOf,
  onChange,
  ratioMeasures = [],
}: Props & {
  readonly entry: QueryCalculation;
  readonly choice: CalculationChoice;
  readonly index: number;
  readonly onChange: (entry: QueryCalculation) => void;
}) {
  // Only the picked measures this kind of calculation can read: no running total of an average.
  const inputs = inputsFor(choice, picked, shapes);
  // A rank, share, total or ratio may read an earlier calculation's column too, as Core
  // allows: not a rank's, share's, total's or per-group value's.
  const earlier = calculationColumns(calculations.slice(0, index))
    .filter((column) => !["rank", "share", "total", "nested"].includes(column.kind))
    .map((column) => column.name);
  const options = (current: readonly string[], more: readonly string[] = []) =>
    [...new Set([...inputs, ...more, ...current])].map((name) => ({
      value: name,
      label: labelOf(name),
    }));
  const measureRow = (current: string, set: (measure: string) => void, more?: string[]) => (
    <OptionRow label="Measure">
      <SelectOption
        label="Measure"
        autoLabel={null}
        value={current}
        options={options([current], more)}
        onChange={(value) => value && set(value)}
      />
    </OptionRow>
  );
  // Only units the tile's grain can count in whole periods (Core's rule), the one set kept.
  const interval = (
    amount: number,
    unit: string,
    set: (amount: number, unit: TimeGrain) => void,
    label: string,
    units: readonly TimeGrain[] = GRAINS,
    max: (unit: TimeGrain) => number = () => 1000,
  ): ReactNode => (
    <OptionRow label={label}>
      <NumberOption
        label="How many"
        value={amount}
        placeholder="1"
        min={1}
        max={max(unit as TimeGrain)}
        integer
        onChange={(value) => value && set(value, unit as TimeGrain)}
      />
      <SelectOption
        label="Unit"
        autoLabel={null}
        value={unit}
        options={[...new Set([...units, unit as TimeGrain])].map((grain) => ({
          value: grain,
          label: grainLabel(grain, true),
        }))}
        onChange={(value) =>
          value && set(Math.min(amount, max(value as TimeGrain)), value as TimeGrain)
        }
      />
    </OptionRow>
  );
  const grain = by ?? "day";
  const partition = (
    current: readonly string[] | undefined,
    set: (names: string[]) => void,
    label: string,
  ) =>
    partitions.length ? (
      <OptionRow label={label}>
        {[...new Set([...partitions, ...(current ?? [])])].map((name) => (
          <CheckOption
            key={name}
            label={labelOf(name)}
            checked={current?.includes(name) ?? false}
            onChange={(checked) =>
              set(
                checked
                  ? [...(current ?? []), name]
                  : (current ?? []).filter((item) => item !== name),
              )
            }
          />
        ))}
      </OptionRow>
    ) : null;

  if ("window" in entry) {
    const window = entry.window;
    const set = (patch: object) =>
      onChange({ name: entry.name, window: { ...window, ...patch } } as QueryCalculation);
    return (
      <>
        {measureRow(window.measure, (measure) => set({ measure }))}
        {"trailing" in window && ROLLING_PRESETS[grain].length > 1 ? (
          <OptionRow label="Window">
            <Segmented
              label="Window"
              value={`${window.trailing.amount}-${window.trailing.unit}`}
              options={ROLLING_PRESETS[grain].map(({ amount, unit }) => ({
                value: `${amount}-${unit}`,
                label: `${amount} ${grainLabel(unit, amount !== 1).toLowerCase()}`,
              }))}
              onChange={(value) => {
                const preset = ROLLING_PRESETS[grain].find(
                  ({ amount, unit }) => `${amount}-${unit}` === value,
                );
                if (preset) set({ trailing: { ...preset } });
              }}
            />
          </OptionRow>
        ) : null}
        {"trailing" in window
          ? interval(
              window.trailing.amount,
              window.trailing.unit,
              (amount, unit) => set({ trailing: { amount, unit } }),
              "Over the last",
              windowUnits(grain),
              (unit) => maxWindowAmount(unit, grain),
            )
          : null}
        {"toDate" in window ? (
          <OptionRow label="To date of">
            <SelectOption
              label="To date of"
              autoLabel={null}
              value={window.toDate}
              options={[
                ...new Set([
                  ...toDateGrainsFor(grain),
                  window.toDate as (typeof TO_DATE_GRAINS)[number],
                ]),
              ].map((period) => ({
                value: period,
                label: `${grainLabel(period)} to date`,
              }))}
              onChange={(toDate) => toDate && set({ toDate })}
            />
          </OptionRow>
        ) : null}
      </>
    );
  }
  if ("shift" in entry) {
    const shift = entry.shift;
    return (
      <>
        {measureRow(shift.measure, (measure) =>
          onChange({ name: entry.name, shift: { ...shift, measure } }),
        )}
        {interval(
          shift.amount,
          shift.unit,
          (amount, unit) => onChange({ name: entry.name, shift: { ...shift, amount, unit } }),
          "Earlier by",
          shiftUnits(grain),
        )}
      </>
    );
  }
  if ("compare" in entry) {
    const compare = entry.compare;
    const measures = compare.measures ?? [];
    const offered = [...new Set([...comparable(inputs, calculations, entry.name), ...measures])];
    return (
      <>
        <OptionRow label="Compare with">
          <Segmented
            label="Compare with"
            value={compare.to}
            options={[
              { value: "previousPeriod", label: "Previous period" },
              { value: "previousYear", label: "Previous year" },
            ]}
            onChange={(to) => to && onChange({ name: entry.name, compare: { ...compare, to } })}
          />
        </OptionRow>
        <OptionRow label="Measures">
          {offered.map((name) => (
            <CheckOption
              key={name}
              label={labelOf(name)}
              checked={measures.includes(name)}
              onChange={(checked) => {
                const next = checked
                  ? offered.filter((item) => item === name || measures.includes(item))
                  : measures.filter((item) => item !== name);
                // A compare takes at least one measure: remove the chip to drop it.
                if (next.length)
                  onChange({ name: entry.name, compare: { ...compare, measures: next } });
              }}
            />
          ))}
        </OptionRow>
      </>
    );
  }
  if ("share" in entry) {
    const share = entry.share;
    return (
      <>
        {measureRow(
          share.measure,
          (measure) => onChange({ name: entry.name, share: { ...share, measure } }),
          earlier,
        )}
        {partition(
          share.of,
          (of) => {
            const next: { measure: string; of?: string[] } = { measure: share.measure };
            if (of.length) next.of = of;
            onChange({ name: entry.name, share: next });
          },
          "Of the total in each",
        )}
      </>
    );
  }
  if ("rank" in entry) {
    const rank = entry.rank;
    const set = (patch: Partial<typeof rank>) => {
      const next: Record<string, unknown> = { ...rank, ...patch };
      // Highest first is Core's default, which chat leaves unsaid.
      if (next.direction === "desc" && rank.direction === undefined) delete next.direction;
      if (Array.isArray(next.within) && !next.within.length && rank.within === undefined)
        delete next.within;
      onChange({ name: entry.name, rank: next } as QueryCalculation);
    };
    return (
      <>
        {measureRow(rank.measure, (measure) => set({ measure }), earlier)}
        <OptionRow label="Rank 1 is">
          <Segmented
            label="Rank 1 is"
            value={rank.direction ?? "desc"}
            options={[
              { value: "desc", label: "Highest" },
              { value: "asc", label: "Lowest" },
            ]}
            onChange={(direction) => direction && set({ direction })}
          />
        </OptionRow>
        {partition(rank.within, (within) => set({ within }), "Within each")}
      </>
    );
  }
  if (choice === "ratio" && "formula" in entry) {
    const [left, right] = entry.formula.args as readonly string[];
    const set = (op: string, args: readonly [string, string]) =>
      onChange({ name: entry.name, formula: { op, args: [...args] } } as QueryCalculation);
    const pick = (value: string, current: string, label: string, apply: (v: string) => void) => (
      <SelectOption
        label={label}
        autoLabel={null}
        value={value}
        options={options([current], [...ratioMeasures, ...earlier])}
        onChange={(next) => next && apply(next)}
      />
    );
    return (
      <>
        <OptionRow label="Measure">
          {pick(left!, left!, "First measure", (value) => set(entry.formula.op, [value, right!]))}
        </OptionRow>
        <OptionRow label="">
          <SelectOption
            label="Operation"
            autoLabel={null}
            value={entry.formula.op}
            options={PAIR_OPS.map((op) => ({ value: op, label: PAIR_LABELS[op] }))}
            onChange={(op) => op && set(op, [left!, right!])}
          />
        </OptionRow>
        <OptionRow label="">
          {pick(right!, right!, "Second measure", (value) => set(entry.formula.op, [left!, value]))}
        </OptionRow>
      </>
    );
  }
  return null;
}
