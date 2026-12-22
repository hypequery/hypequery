"use client";

import { useId, useState } from "react";
import { Button } from "../../button";
import { Input } from "../../input";
import {
  OPERATOR_LABELS,
  parseFilterValue,
  type FilterChip,
  type Scalar,
} from "../lib/filter-value";
import type { DashboardFilterOption } from "../lib/tile-query";

/**
 * A bound for "is more than", "is at most" and the like, or both bounds for
 * "is between": numbers aren't picked from a list, so they're entered here.
 */
export function RangeValue({
  option,
  chip,
  onApply,
}: {
  option: DashboardFilterOption;
  chip: FilterChip;
  onApply: (values: readonly Scalar[]) => void;
}) {
  const id = useId();
  const between = chip.operator === "between";
  const [low, setLow] = useState(chip.values[0] == null ? "" : String(chip.values[0]));
  const [high, setHigh] = useState(chip.values[1] == null ? "" : String(chip.values[1]));
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      aria-label={`${option.label} ${OPERATOR_LABELS[chip.operator]}`}
      className="space-y-2 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = parseFilterValue(
          option,
          chip.operator,
          between ? `${low.replaceAll(",", "")},${high.replaceAll(",", "")}` : low,
        );
        if (!parsed.ok) return setError(parsed.message);
        onApply(Array.isArray(parsed.value) ? parsed.value : [parsed.value as Scalar]);
      }}
    >
      <p className="text-base text-muted-foreground">
        <span className="font-medium text-foreground">{option.label}</span>{" "}
        {OPERATOR_LABELS[chip.operator]}
      </p>
      <div className="flex items-center gap-1.5">
        <label htmlFor={`${id}-low`} className="sr-only">
          {between ? "From" : "Value"}
        </label>
        <Input
          id={`${id}-low`}
          autoFocus
          className="h-8 text-base"
          inputMode={option.type === "number" ? "decimal" : undefined}
          value={low}
          aria-invalid={error ? true : undefined}
          onChange={(event) => {
            setLow(event.target.value);
            setError(null);
          }}
        />
        {between ? (
          <>
            <span aria-hidden className="text-muted-foreground">
              –
            </span>
            <label htmlFor={`${id}-high`} className="sr-only">
              To
            </label>
            <Input
              id={`${id}-high`}
              className="h-8 text-base"
              inputMode={option.type === "number" ? "decimal" : undefined}
              value={high}
              aria-invalid={error ? true : undefined}
              onChange={(event) => {
                setHigh(event.target.value);
                setError(null);
              }}
            />
          </>
        ) : null}
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <Button type="submit" size="sm" className="h-7 w-full text-base">
        Apply
      </Button>
    </form>
  );
}
