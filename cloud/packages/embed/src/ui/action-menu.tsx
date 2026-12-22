"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { RiMoreLine as More } from "@remixicon/react";
import { Button, IconButton } from "./button";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { cn } from "./utils";

/** Closes the menu an item is in; nothing outside a `MoreActionsMenu`. */
const CloseMenu = createContext<() => void>(() => {});

/**
 * A menu of actions in a popover: items with an icon, separators and a
 * quiet heading. Use these for every "more actions" menu (a dashboard's, a
 * tile's, the account menu) so they all read the same.
 */
export function ActionMenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="menu" aria-label={label}>
      {children}
    </div>
  );
}

/**
 * A "more actions" button (the ⋯ icon) that opens an `ActionMenu`; choosing
 * an item closes it. `label` names both the button and the menu.
 */
export function MoreActionsMenu({
  label,
  tooltip = "More actions",
  align = "end",
  width = "w-48",
  triggerClassName,
  children,
}: {
  label: string;
  tooltip?: string;
  align?: "start" | "center" | "end";
  /** The menu's width class. */
  width?: string;
  /** The button's classes, or a function of whether the menu is open. */
  triggerClassName?: string | ((open: boolean) => string);
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton
          type="button"
          variant="ghost"
          tooltip={tooltip}
          aria-label={label}
          className={
            typeof triggerClassName === "function" ? triggerClassName(open) : triggerClassName
          }
        >
          <More />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent
        align={align}
        className={cn(width, "rounded-lg p-1")}
        // An item that opens a dialog (confirm a delete, say) keeps focus there:
        // closing the menu doesn't pull it back to the trigger.
        onCloseAutoFocus={(event) => {
          if (openDialogOutsideMenus()) event.preventDefault();
        }}
      >
        <CloseMenu.Provider value={() => setOpen(false)}>
          <ActionMenu label={label}>{children}</ActionMenu>
        </CloseMenu.Provider>
      </PopoverContent>
    </Popover>
  );
}

/** A dialog open on the page that isn't a menu or popover (those sit in Radix's popper wrapper). */
function openDialogOutsideMenus() {
  return [
    ...document.querySelectorAll(
      '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
    ),
  ].some((element) => !element.closest("[data-radix-popper-content-wrapper]"));
}

type ActionMenuItemProps = {
  children: ReactNode;
  destructive?: boolean;
  disabled?: boolean;
  /** A toggle's state, shown and announced as a checked item. */
  checked?: boolean;
  "aria-label"?: string;
} & (
  | { onSelect: () => void; href?: never }
  /** A link to another page instead of an action. */
  | { href: string; onSelect?: never }
);

export function ActionMenuItem({
  onSelect,
  href,
  children,
  destructive,
  disabled,
  checked,
  "aria-label": ariaLabel,
}: ActionMenuItemProps) {
  const close = useContext(CloseMenu);
  return (
    <Button
      type={href ? undefined : "button"}
      variant="ghost"
      size="sm"
      asChild={Boolean(href)}
      role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        onSelect?.();
        close();
      }}
      className={cn(
        // A long label wraps inside the menu instead of running past its edge.
        "h-auto w-full justify-start gap-2 whitespace-normal px-2 py-1.5 text-left text-base font-normal focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:bg-accent-soft [&_svg]:size-3.5",
        destructive ? "text-destructive hover:text-destructive" : "[&_svg]:text-muted-foreground",
      )}
    >
      {href ? <a href={href}>{children}</a> : children}
    </Button>
  );
}

export function ActionMenuSeparator() {
  return <div role="separator" className="-mx-1 my-1 h-px bg-border" />;
}

export function ActionMenuLabel({ children }: { children: ReactNode }) {
  return <p className="truncate px-2 pt-1 pb-1.5 text-xs text-muted-foreground">{children}</p>;
}
