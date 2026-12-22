"use client";

import Link from "next/link";
import { useId, useState, type MouseEvent, type ReactNode } from "react";
import { RiArrowRightSLine as Chevron, RiLockLine as Lock } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { ResizableSidebar } from "@/components/ui/resizable-sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * One row of a page sidebar. A row is a link (`href`), an action
 * (`onSelect`), or a section (`children`) that expands and collapses in
 * place. Ids are unique across the whole tree.
 */
export type SidebarNavigationItem = {
  id: string;
  label: string;
  active?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
  /** A heading shown above the first top-level item of each run of items with the same group. */
  group?: string;
  /** Shown locked, not selectable, with why on hover and focus. */
  unavailable?: string;
  href?: string;
  /** Handles a plain click in the page; with `href`, other clicks still open the link. */
  onSelect?: () => void;
  /** The section's pages, indented beneath it while it is expanded. */
  children?: readonly SidebarNavigationItem[];
};

const itemHandledByLink = (event: MouseEvent) =>
  event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
const itemClassName =
  "flex h-8 w-full shrink-0 justify-start gap-2 rounded-md px-3 text-left text-base font-medium transition-colors";
const idleClassName = "text-muted-foreground hover:bg-accent-soft hover:text-foreground";
const activeClassName = "bg-accent-soft text-foreground";

/** The sections holding the active page, outermost first. */
export function activeTrail(items: readonly SidebarNavigationItem[]): string[] {
  for (const item of items) {
    if (!item.children) continue;
    if (item.children.some((child) => child.active)) return [item.id];
    const inner = activeTrail(item.children);
    if (inner.length) return [item.id, ...inner];
  }
  return [];
}
const holdsActive = (item: SidebarNavigationItem): boolean =>
  Boolean(item.children?.some((child) => child.active || holdsActive(child)));

/**
 * The shared page sidebar (Data model, Settings, APIs): one list, without a
 * redundant heading, whose sections expand and collapse in place. The active
 * page's sections open by themselves; several may be open at once.
 */
export function SidebarNavigation({
  label,
  items,
  footer,
  loading = false,
  emptyMessage,
  className,
}: {
  label: string;
  items: readonly SidebarNavigationItem[];
  footer?: ReactNode;
  loading?: boolean;
  emptyMessage?: string;
  className?: string;
}) {
  const baseId = useId();
  // The active page's sections open whenever it moves; what the member opened or closed stays.
  const trail = activeTrail(items);
  const trailKey = trail.join("\n");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(trail));
  const [shownTrail, setShownTrail] = useState(trailKey);
  if (shownTrail !== trailKey) {
    setShownTrail(trailKey);
    setExpanded((current) => new Set([...current, ...trail]));
  }
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const row = (item: SidebarNavigationItem, path: string): ReactNode => {
    const content = (
      <>
        {item.leading}
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {item.trailing}
      </>
    );
    const classes = cn(itemClassName, item.active ? activeClassName : idleClassName);

    if (item.unavailable) {
      const reasonId = `${baseId}-${path}-reason`;
      return (
        // The shared Button's own tooltip: a Radix trigger wrapped around it never opened.
        // Focusable, so the reason is there for the keyboard too; it does nothing.
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-disabled="true"
          aria-describedby={reasonId}
          data-locked=""
          tooltip={item.unavailable}
          // The tooltip would otherwise name the control; its name stays the item's label.
          aria-label={typeof item.label === "string" ? item.label : undefined}
          className={cn(
            itemClassName,
            // The Button drops pointer events when aria-disabled; the tooltip needs hover.
            "aria-disabled:pointer-events-auto aria-disabled:cursor-not-allowed text-text-dim hover:bg-transparent hover:text-text-dim",
          )}
        >
          {content}
          <Lock aria-hidden className="size-3.5 shrink-0" />
          <span id={reasonId} hidden>
            {item.unavailable}
          </span>
        </Button>
      );
    }

    if (item.children) {
      const open = expanded.has(item.id);
      const listId = `${baseId}-${path}`;
      return (
        <>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => toggle(item.id)}
            className={cn(
              itemClassName,
              idleClassName,
              // Closed over the open page: still say where you are.
              !open && holdsActive(item) && "text-foreground",
            )}
          >
            {content}
            <Chevron
              aria-hidden
              className={cn(
                "size-4 shrink-0 text-text-dim transition-transform duration-150 motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
          </Button>
          <ul
            id={listId}
            hidden={!open}
            aria-label={item.label}
            className="ml-3 mt-0.5 space-y-0.5 border-l border-border pl-2"
          >
            {item.children.map((child, index) => (
              <li key={child.id}>{row(child, `${path}-${index}`)}</li>
            ))}
          </ul>
        </>
      );
    }

    if (item.href) {
      return (
        <Button asChild variant="ghost" size="sm" className={classes}>
          <Link
            href={item.href}
            aria-current={item.active ? "page" : undefined}
            prefetch={item.onSelect ? false : undefined}
            onClick={
              item.onSelect
                ? (event) => {
                    if (itemHandledByLink(event)) return;
                    event.preventDefault();
                    item.onSelect?.();
                  }
                : undefined
            }
          >
            {content}
          </Link>
        </Button>
      );
    }

    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={classes}
        onClick={item.onSelect}
        aria-current={item.active ? "true" : undefined}
      >
        {content}
      </Button>
    );
  };

  return (
    <nav aria-label={label} className={cn("flex h-full min-h-0 flex-col px-3 py-3", className)}>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
        {loading
          ? Array.from({ length: 5 }, (_, index) => (
              <li key={index} aria-hidden className={cn(itemClassName, "items-center")}>
                <Skeleton className={index % 2 ? "h-3 w-28" : "h-3 w-20"} />
              </li>
            ))
          : items.map((item, index) => {
              const heading =
                item.group && item.group !== items[index - 1]?.group ? item.group : null;
              return (
                <li key={item.id}>
                  {heading ? (
                    <p
                      className={cn(
                        "px-3 pb-1 text-xs font-medium text-text-dim",
                        index === 0 ? "pt-1" : "pt-4",
                      )}
                    >
                      {heading}
                    </p>
                  ) : null}
                  {row(item, String(index))}
                </li>
              );
            })}
        {!loading && !items.length && emptyMessage ? (
          <li className="px-3 py-4 text-base text-muted-foreground">{emptyMessage}</li>
        ) : null}
      </ul>
      {footer ? (
        <div className="mt-3 shrink-0 border-t border-border px-3 pt-3 text-xs text-text-dim">
          {footer}
        </div>
      ) : null}
    </nav>
  );
}

/** Shared layout, navigation and resizing for Data Model and Settings. */
export function ContentSidebar({
  storageKey,
  label,
  navigationLabel,
  collapsible,
  ...navigation
}: {
  storageKey: string;
  label: string;
  navigationLabel: string;
  /** False keeps it open whatever the app-wide collapse says; it still resizes. */
  collapsible?: boolean;
} & Omit<Parameters<typeof SidebarNavigation>[0], "label">) {
  return (
    <ResizableSidebar storageKey={storageKey} label={label} collapsible={collapsible}>
      <SidebarNavigation label={navigationLabel} {...navigation} />
    </ResizableSidebar>
  );
}
