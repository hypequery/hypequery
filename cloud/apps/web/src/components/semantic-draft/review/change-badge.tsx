import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** How an added, modified or removed change looks on the review and update pages. */
export const CHANGE_STYLES = {
  added: { symbol: "+", tone: "bg-success/10 text-emerald-800 dark:text-emerald-300" },
  modified: { symbol: "~", tone: "bg-amber-500/10 text-amber-800 dark:text-amber-300" },
  removed: { symbol: "−", tone: "bg-destructive/10 text-destructive" },
} as const;

/** A change's symbol on its colour: a square in lists, wider beside a heading. */
export function ChangeBadge({
  change,
  heading = false,
}: {
  change: keyof typeof CHANGE_STYLES;
  heading?: boolean;
}) {
  const { symbol, tone } = CHANGE_STYLES[change];
  return (
    <span
      aria-label={change}
      className={cn(
        "font-mono",
        heading
          ? "rounded-md px-2 py-1"
          : "flex size-6 shrink-0 items-center justify-center rounded-md text-base",
        tone,
      )}
    >
      {symbol}
    </span>
  );
}

/** One change in the review's sidebar; choosing it shows it in the main view. */
export function ChangeNavButton({
  change,
  selected,
  onSelect,
  name,
  note,
  children,
}: {
  change: keyof typeof CHANGE_STYLES;
  selected: boolean;
  onSelect: () => void;
  name: ReactNode;
  /** Under the name, e.g. what kind of item it is. */
  note: ReactNode;
  /** Warnings at the end, e.g. "BREAKING". */
  children?: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-pressed={selected}
      aria-controls="review-change-detail"
      onClick={onSelect}
      className={cn(
        "mb-1 h-auto min-h-12 w-full justify-start gap-2.5 rounded-lg px-3 py-2 text-left whitespace-normal",
        selected && "bg-accent-soft",
      )}
    >
      <ChangeBadge change={change} />
      <span className="min-w-0 flex-1">
        {name}
        <span className="text-xs font-normal text-muted-foreground">{note}</span>
      </span>
      {children}
    </Button>
  );
}
