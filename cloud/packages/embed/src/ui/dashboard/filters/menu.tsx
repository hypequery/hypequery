"use client";

import { forwardRef, type ComponentProps, type ReactNode } from "react";
import { RiCheckLine as Check, RiSearchLine as Search } from "@remixicon/react";
import { Button } from "../../button";
import { Input } from "../../input";
import { cn } from "../../utils";

/** A key as the filter board shows it ("F", "esc"). */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "rounded border border-border bg-card px-1 py-0.5 font-sans text-xs leading-none text-muted-foreground",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/** A menu's search row: the field, and what's being searched or a key hint. */
export const MenuSearch = forwardRef<
  HTMLInputElement,
  Omit<ComponentProps<typeof Input>, "type"> & { lead?: ReactNode; trail?: ReactNode }
>(({ lead, trail, className, ...props }, ref) => (
  <div className="flex h-9 items-center gap-2 border-b border-border px-3 text-muted-foreground">
    {lead ?? <Search aria-hidden className="size-3.5 shrink-0" />}
    <Input
      ref={ref}
      type="search"
      autoComplete="off"
      className={cn(
        "h-8 min-w-0 flex-1 border-0 bg-transparent px-0 text-base focus-visible:border-0",
        className,
      )}
      {...props}
    />
    {trail}
  </div>
));
MenuSearch.displayName = "MenuSearch";

/** A row in a filter menu: an option, or a radio item for conditions. */
export const MenuItem = forwardRef<HTMLButtonElement, ComponentProps<typeof Button>>(
  ({ className, ...props }, ref) => (
    <Button
      ref={ref}
      type="button"
      variant="ghost"
      className={cn(
        "h-[30px] w-full justify-start gap-2.5 rounded-[5px] px-2 text-left text-base font-normal",
        "focus-visible:bg-accent-soft focus-visible:ring-0 focus-visible:ring-offset-0",
        "disabled:text-muted-foreground [&_svg]:size-3.5",
        className,
      )}
      {...props}
    />
  ),
);
MenuItem.displayName = "MenuItem";

/** A multi-select row's checkbox, drawn: the row itself is the option. */
export function CheckBox({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-3.5 shrink-0 items-center justify-center rounded border",
        on ? "border-primary bg-primary text-primary-foreground" : "border-border-strong",
      )}
    >
      {on ? <Check className="!size-2.5" /> : null}
    </span>
  );
}

/** A count or hint at a row's end. */
export function Trailing({ children }: { children: ReactNode }) {
  return (
    <span className="ml-auto pl-2 text-base tabular-nums text-muted-foreground">{children}</span>
  );
}

/** A menu's footer line: key hints, or what the counts reflect. */
export function MenuFoot({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 border-t border-border px-2.5 py-2 text-base text-muted-foreground">
      {children}
    </div>
  );
}
