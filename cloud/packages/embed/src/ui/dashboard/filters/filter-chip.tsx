"use client";

import { useRef } from "react";
import { RiErrorWarningLine as Warning } from "@remixicon/react";
import { Popover, PopoverAnchor, PopoverContent } from "../../popover";
import {
  OPERATOR_LABELS,
  chipComplete,
  chipValueText,
  picksValues,
  toggleValue,
  withOperator,
  type FilterChip as Chip,
} from "../lib/filter-value";
import { isNullCheck, type DashboardFilterOption } from "../lib/tile-query";
import { ChipPart, ChipShell, ChipText, RemovePart } from "./chip";
import { ConditionMenu } from "./condition-menu";
import { RangeValue } from "./range-value";
import type { OpenMenu, ValueLoader } from "./types";
import { ValueList } from "./value-list";

const popover = "w-[270px] overflow-hidden rounded-lg p-0";

/**
 * One filter as a chip: field, condition and value each open their menu, ×
 * removes it. A filter no tile's dataset declares any more is shown, not
 * applied, and can only be removed.
 */
export function FilterChip({
  chip,
  option,
  open,
  warning,
  loadValues,
  onOpen,
  onChange,
  onRemove,
}: {
  chip: Chip;
  option: DashboardFilterOption | undefined;
  open: NonNullable<OpenMenu>["menu"] | null;
  warning?: string;
  loadValues: ValueLoader;
  onOpen: (menu: NonNullable<OpenMenu>["menu"] | null) => void;
  onChange: (chip: Chip) => void;
  onRemove: () => void;
}) {
  const opener = useRef<HTMLButtonElement | null>(null);
  const valuePart = useRef<HTMLButtonElement>(null);
  const label = option?.label ?? chip.filter;
  const condition = OPERATOR_LABELS[chip.operator];
  const value = chipValueText(chip);
  const valueFree = isNullCheck(chip.operator);
  const incomplete = !chipComplete(chip);
  function show(menu: NonNullable<OpenMenu>["menu"], part: HTMLButtonElement) {
    opener.current = part;
    onOpen(open === menu ? null : menu);
  }

  if (!option)
    return (
      <ChipShell label={label} warning={warning} onRemove={onRemove}>
        <ChipText kind="field">
          <Warning aria-hidden className="text-destructive" />
          {label}
        </ChipText>
        <ChipText kind="field">{condition}</ChipText>
        <ChipText kind="value">
          <span className="truncate">{value}</span>
        </ChipText>
        <RemovePart label={label} onRemove={onRemove} />
      </ChipShell>
    );

  return (
    <Popover open={open !== null} onOpenChange={(next) => (next ? null : onOpen(null))}>
      <PopoverAnchor asChild>
        <ChipShell label={label} incomplete={incomplete} warning={warning} onRemove={onRemove}>
          <ChipPart
            kind="field"
            aria-label={`${label} filter: field ${label}`}
            open={open === "field"}
            onClick={(event) => show("field", event.currentTarget)}
          >
            {warning ? <Warning aria-hidden className="text-destructive" /> : null}
            {label}
          </ChipPart>
          <ChipPart
            kind="condition"
            aria-label={`${label} filter: condition ${condition}`}
            open={open === "condition"}
            onClick={(event) => show("condition", event.currentTarget)}
          >
            {condition}
          </ChipPart>
          {valueFree ? null : (
            <ChipPart
              ref={valuePart}
              kind="value"
              aria-label={`${label} filter: value ${value}`}
              open={open === "values"}
              className={incomplete ? "font-normal text-muted-foreground" : undefined}
              onClick={(event) => show("values", event.currentTarget)}
            >
              <span className="truncate">{value}</span>
            </ChipPart>
          )}
          <RemovePart label={label} onRemove={onRemove} />
        </ChipShell>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className={open === "condition" ? "w-[220px] rounded-lg p-0" : popover}
        aria-label={open === "condition" ? `${label} condition` : `${label} values`}
        onCloseAutoFocus={(event) => {
          // esc returns focus to the part that opened the menu.
          event.preventDefault();
          (opener.current?.isConnected ? opener.current : valuePart.current)?.focus();
          opener.current = null;
        }}
      >
        {open === "condition" ? (
          <ConditionMenu
            label={label}
            operators={option.operators}
            value={chip.operator}
            onPick={(operator) => {
              onChange(withOperator(chip, operator));
              // A condition that takes other values goes straight on to them.
              onOpen(chipComplete(withOperator(chip, operator)) ? null : "values");
            }}
          />
        ) : picksValues(chip.operator) ? (
          <ValueList
            option={option}
            chip={chip}
            loadValues={loadValues}
            onToggle={(picked) => onChange(toggleValue(chip, picked, option.operators))}
            onDone={() => onOpen(null)}
          />
        ) : (
          <RangeValue
            option={option}
            chip={chip}
            onApply={(values) => {
              onChange({ ...chip, values });
              onOpen(null);
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}
