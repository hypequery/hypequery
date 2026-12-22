"use client";

import { RiCheckLine as Check } from "@remixicon/react";
import { OPERATOR_LABELS } from "../lib/filter-value";
import type { SharedFilterOperator } from "../lib/tile-query";
import { cn } from "../../utils";
import { moveThroughList } from "./list-keys";
import { MenuItem } from "./menu";

/** The board's four conditions first, then the comparisons numbers can take. */
const ORDER: readonly SharedFilterOperator[] = [
  "eq",
  "neq",
  "in",
  "notIn",
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
  "isNotNull",
  "isNull",
];

/** A chip's condition menu: the operators its filter declares; picking one closes it. */
export function ConditionMenu({
  label,
  operators,
  value,
  onPick,
}: {
  label: string;
  operators: readonly SharedFilterOperator[];
  value: SharedFilterOperator;
  onPick: (operator: SharedFilterOperator) => void;
}) {
  return (
    <div
      role="menu"
      aria-label={`${label} condition`}
      className="p-1.5"
      onKeyDown={moveThroughList}
    >
      {ORDER.filter((operator) => operators.includes(operator)).map((operator) => (
        <MenuItem
          key={operator}
          role="menuitemradio"
          aria-checked={operator === value}
          autoFocus={operator === value}
          onClick={() => onPick(operator)}
        >
          {OPERATOR_LABELS[operator]}
          <Check
            aria-hidden
            className={cn("ml-auto text-primary", operator !== value && "invisible")}
          />
        </MenuItem>
      ))}
    </div>
  );
}
