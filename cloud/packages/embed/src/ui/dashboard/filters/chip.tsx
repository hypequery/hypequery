"use client";

import { forwardRef, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { RiCloseLine as Close } from "@remixicon/react";
import { Button, IconButton } from "../../button";
import { cn } from "../../utils";

/**
 * A chip part (design "Filters", chip anatomy): its own button, lit on hover
 * by itself, with a 2px accent ring while focused or while its menu is open.
 */
const part =
  "h-auto gap-1.5 px-2 text-base font-normal hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary focus-visible:ring-offset-0 data-[open=true]:ring-2 data-[open=true]:ring-inset data-[open=true]:ring-primary [&_svg]:size-3";

export const ChipPart = forwardRef<
  HTMLButtonElement,
  Omit<ComponentProps<typeof Button>, "size" | "tooltip"> & {
    open?: boolean;
    kind: "field" | "condition" | "value";
  }
>(({ open, kind, className, ...props }, ref) => (
  <Button
    ref={ref}
    type="button"
    variant="ghost"
    data-open={open || undefined}
    aria-expanded={open}
    aria-haspopup="dialog"
    className={cn(
      part,
      kind === "value" ? "min-w-0 font-medium" : "text-muted-foreground",
      className,
    )}
    {...props}
  />
));
ChipPart.displayName = "ChipPart";

/** A part that can't be changed, e.g. on a filter Published no longer declares. */
export function ChipText({ children, kind }: { children: ReactNode; kind: "field" | "value" }) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap px-2 [&_svg]:size-3",
        kind === "value" ? "font-medium" : "text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

/** × on a chip. */
export function RemovePart({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <IconButton
      type="button"
      variant="ghost"
      tooltip={`Remove ${label} filter`}
      className={cn(part, "h-auto w-6 px-0 text-muted-foreground")}
      onClick={onRemove}
    >
      <Close aria-hidden />
    </IconButton>
  );
}

/**
 * The chip around its parts. ⌫ on any focused part removes it; an
 * incomplete chip (no value yet) is dashed and filters nothing.
 */
export const ChipShell = forwardRef<
  HTMLSpanElement,
  Omit<ComponentProps<"span">, "onKeyDown"> & {
    label: string;
    incomplete?: boolean;
    warning?: string;
    onRemove: () => void;
  }
>(({ label, incomplete, warning, onRemove, className, children, ...props }, ref) => (
  // The menus anchor to the whole chip, so the anchor's ref and props land here.
  <span
    ref={ref}
    {...props}
    role="group"
    aria-label={`${label} filter`}
    data-slot="filter-chip"
    title={warning}
    onKeyDown={(event: KeyboardEvent) => {
      if (event.key !== "Backspace" && event.key !== "Delete") return;
      event.preventDefault();
      onRemove();
    }}
    className={cn(
      "inline-flex h-[26px] max-w-full items-stretch divide-x overflow-hidden rounded-md border bg-card text-base",
      incomplete ? "divide-dashed border-dashed border-border-strong" : "divide-border",
      warning ? "border-destructive/50" : !incomplete && "border-border",
      className,
    )}
  >
    {children}
  </span>
));
ChipShell.displayName = "ChipShell";
