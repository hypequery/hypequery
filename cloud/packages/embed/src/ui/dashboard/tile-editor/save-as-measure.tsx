"use client";

import { Button } from "../../button";
import type { QueryCalculation, QueryFormulaArgument } from "../lib/calculations";
import type { TileFilter } from "../lib/document";

/**
 * "Save as a measure" (decision 0032 §5): a number built on a tile that
 * someone could quote without the chart (a measure's own filter, a ratio),
 * handed to the host to write into its model. The app saves it into a draft;
 * the embed SDK offers nothing unless its host does.
 */
export type SaveAsMeasureRequest = {
  readonly dataset: string;
  /** The tile's own name for it, offered as the measure's name. */
  readonly name: string;
  readonly label: string;
  /** How the tile reads it: "Revenue (plan is “pro”)". */
  readonly description: string;
  readonly from:
    | { readonly kind: "filter"; readonly measure: string; readonly where: readonly TileFilter[] }
    | {
        readonly kind: "formula";
        readonly formula: Extract<QueryCalculation, { readonly formula: unknown }>["formula"];
      };
};

/** What the action does on a chip: why it's greyed, or what it sends. */
export type SaveAsMeasureAction = {
  readonly reason: string | null;
  readonly onSelect: () => void;
};

/** Why a formula can't be saved: it reads something that isn't one of the dataset's own measures. */
export function formulaSaveReason(
  args: readonly QueryFormulaArgument[],
  own: ReadonlySet<string>,
  labelOf: (name: string) => string,
): string | null {
  for (const arg of args) {
    if (typeof arg === "number") continue;
    if (typeof arg === "string") {
      if (!own.has(arg)) return `Save ${labelOf(arg)} as a measure first.`;
      continue;
    }
    const nested = formulaSaveReason(arg.args, own, labelOf);
    if (nested) return nested;
  }
  return null;
}

/** Why a measure's own filter can't be saved yet. */
export function filterSaveReason(where: readonly TileFilter[]): string | null {
  if (!where.length) return "Add a condition first.";
  if (where.some((filter) => filter.left.name.includes(".")))
    return "A condition on a related dataset's field can't be saved with a measure.";
  return null;
}

/** The action at the foot of a chip's options. */
export function SaveAsMeasureButton({
  action,
  onDone,
}: {
  readonly action: SaveAsMeasureAction;
  /** Closes the options first, so the host's dialog takes the focus. */
  readonly onDone?: () => void;
}) {
  return (
    <div className="flex justify-end border-t border-border pt-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={Boolean(action.reason)}
        {...(action.reason ? { title: action.reason } : {})}
        onClick={() => {
          onDone?.();
          action.onSelect();
        }}
      >
        Save as a measure
      </Button>
    </div>
  );
}
