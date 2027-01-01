"use client";

import type { QueryCalculation } from "../lib/calculations";
import { maxWindowAmount, windowUnits } from "./calculation-draft";
import {
  SHOW_AS,
  measureOptionsOf,
  optionReasons,
  withCompare,
  withShowAs,
  type CompareTo,
  type OptionContext,
  type ShowAs,
} from "./measure-options";
import { CheckOption, NumberOption, OptionRow, Segmented, SelectOption } from "./option-controls";
import type { TimeGrain } from "./tile-draft";

const unitLabel = (unit: string, amount: number) =>
  `${unit.charAt(0).toUpperCase()}${unit.slice(1)}${amount === 1 ? "" : "s"}`;

export type WholeTileCompare = {
  readonly value: CompareTo | null;
  /** Why it can't be compared now. */
  readonly reason: string | null;
  readonly onChange: (to: CompareTo | null) => void;
};

/**
 * A measure's own options: how it shows, and what it's compared with. Each writes one of Core's calculations reading the
 * measure; an option the tile can't take now is greyed, saying why on hover.
 */
export function MeasureOptionsPanel({
  column,
  context,
  partitions,
  labelOf,
  wholeTile,
  onCalculations,
}: {
  /** The measure's column: a measure's name, or a filtered measure's. */
  readonly column: string;
  readonly context: OptionContext;
  /** What a share may be of: the tile's groups, and `period` with a grain. */
  readonly partitions: readonly string[];
  readonly labelOf: (name: string) => string;
  /** Set where Compare is the whole tile's, not this measure's: a number, or a chart along time. */
  readonly wholeTile?: WholeTileCompare | undefined;
  readonly onCalculations: (calculations: QueryCalculation[]) => void;
}) {
  const options = measureOptionsOf(context.calculations, column);
  const reasons = optionReasons(column, context);
  const replace = (entry: QueryCalculation, next: QueryCalculation) =>
    onCalculations(context.calculations.map((item) => (item === entry ? next : item)));
  const shown = options.shown;
  const compareReason = wholeTile ? wholeTile.reason : reasons.compare;
  const grain: TimeGrain = context.by ?? "day";
  return (
    <div className="space-y-2">
      <OptionRow label="Show as">
        <Segmented<ShowAs>
          label="Show as"
          value={options.showAs}
          options={SHOW_AS.map((option) => ({
            ...option,
            reason: reasons.showAs[option.value] ?? null,
          }))}
          onChange={(value) =>
            value && value !== options.showAs && onCalculations(withShowAs(column, value, context))
          }
        />
      </OptionRow>
      {shown && "window" in shown && "trailing" in shown.window ? (
        <OptionRow label="">
          <span className="text-muted-foreground">over the last</span>
          <NumberOption
            label="How many"
            value={shown.window.trailing.amount}
            placeholder="1"
            min={1}
            max={maxWindowAmount(shown.window.trailing.unit as TimeGrain, grain)}
            integer
            onChange={(amount) =>
              amount &&
              "window" in shown &&
              "trailing" in shown.window &&
              replace(shown, {
                ...shown,
                window: { ...shown.window, trailing: { ...shown.window.trailing, amount } },
              } as QueryCalculation)
            }
          />
          <SelectOption
            label="Unit"
            autoLabel={null}
            value={shown.window.trailing.unit}
            options={[...new Set([...windowUnits(grain), shown.window.trailing.unit])].map(
              (unit) => ({
                value: unit,
                label: unitLabel(
                  unit,
                  "window" in shown && "trailing" in shown.window
                    ? shown.window.trailing.amount
                    : 2,
                ),
              }),
            )}
            onChange={(unit) =>
              unit &&
              "window" in shown &&
              "trailing" in shown.window &&
              replace(shown, {
                ...shown,
                window: {
                  ...shown.window,
                  trailing: {
                    unit,
                    amount: Math.min(
                      shown.window.trailing.amount,
                      maxWindowAmount(unit as TimeGrain, grain),
                    ),
                  },
                },
              } as QueryCalculation)
            }
          />
        </OptionRow>
      ) : null}
      {shown && "share" in shown && partitions.length ? (
        <OptionRow label="Of the total in">
          {[...new Set([...partitions, ...(shown.share.of ?? [])])].map((name) => (
            <CheckOption
              key={name}
              label={labelOf(name)}
              checked={shown.share.of?.includes(name) ?? false}
              onChange={(checked) => {
                if (!("share" in shown)) return;
                const current = shown.share.of ?? [];
                const of = checked ? [...current, name] : current.filter((item) => item !== name);
                const share: { measure: string; of?: string[] } = {
                  measure: shown.share.measure,
                };
                if (of.length) share.of = of;
                replace(shown, { name: shown.name, share } as QueryCalculation);
              }}
            />
          ))}
        </OptionRow>
      ) : null}
      <OptionRow label="Compare">
        <Segmented<CompareTo | "none">
          label="Compare"
          value={(wholeTile ? wholeTile.value : options.compare) ?? "none"}
          options={[
            { value: "none", label: "None" },
            {
              value: "previousPeriod",
              // On its own, a measure reads the period before: a day's, by day.
              label: !wholeTile && context.by ? `Previous ${context.by}` : "Previous period",
              reason: compareReason,
            },
            { value: "previousYear", label: "Previous year", reason: compareReason },
          ]}
          onChange={(value) => {
            if (!value) return;
            const to = value === "none" ? null : value;
            if (wholeTile) wholeTile.onChange(to);
            else onCalculations(withCompare(column, to, context));
          }}
        />
      </OptionRow>
    </div>
  );
}
