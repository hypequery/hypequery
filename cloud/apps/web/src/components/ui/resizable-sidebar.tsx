"use client";

import { useRef, useState, type ReactNode } from "react";
import {
  RiLayoutLeftLine as PanelLeftClose,
  RiLayoutLeft2Line as PanelLeftOpen,
} from "@remixicon/react";
import { IconButton } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  useSidebarState,
  normalizeSidebarWidth as normalize,
  SIDEBAR_COLLAPSED_WIDTH as COLLAPSED_WIDTH,
  SIDEBAR_MIN_WIDTH as MIN_WIDTH,
  SIDEBAR_MAX_WIDTH as MAX_WIDTH,
} from "@/lib/client/sidebar-state";

/** Matches the sidebar's own open and close animation. */
const SLIDE = "duration-200 ease-out motion-reduce:transition-none";

/**
 * The toggle's place in the navbar, always there so what follows it can move:
 * on a page with a content sidebar it grows to fit the toggle, which pushes
 * the rest of the navbar right; without one it closes up.
 */
export function SidebarToggleSlot({
  storageKey,
  className,
}: {
  /** The page's sidebar, or null when the page has none. */
  storageKey: string | null;
  className?: string;
}) {
  return (
    <div
      data-slot="sidebar-toggle"
      className={cn(
        "flex shrink-0 overflow-hidden transition-[width,opacity]",
        SLIDE,
        storageKey ? "w-9 opacity-100" : "w-0 opacity-0",
        className,
      )}
    >
      {storageKey ? <SidebarToggle storageKey={storageKey} /> : null}
    </div>
  );
}

/** A navbar control for the active page's shared content sidebar. */
export function SidebarToggle({ storageKey, label }: { storageKey: string; label?: string }) {
  const { collapsed, toggle } = useSidebarState(storageKey);
  const action = `${collapsed ? "Expand" : "Collapse"} ${label ? label.toLowerCase() : "sidebar"}`;
  return (
    <IconButton
      type="button"
      variant="ghost"
      tooltip={action}
      className="size-9 shrink-0 rounded-lg text-text-dim hover:text-foreground [&_svg]:size-[18px]"
      aria-label={action}
      aria-expanded={!collapsed}
      aria-controls={storageKey}
      onClick={toggle}
    >
      {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
    </IconButton>
  );
}

export function ResizableSidebar({
  children,
  label,
  storageKey,
  collapsible = true,
}: {
  children: ReactNode;
  label: string;
  storageKey: string;
  /**
   * False keeps it open whatever the app-wide collapse says (the Data model's
   * own route): it still resizes, down to the narrowest width, and has no toggle.
   */
  collapsible?: boolean;
}) {
  const state = useSidebarState(storageKey);
  const { expandedWidth } = state;
  const savedWidth = collapsible ? state.width : expandedWidth;
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const width = liveWidth ?? savedWidth;
  const collapsed = width === COLLAPSED_WIDTH;
  const narrowest = collapsible ? COLLAPSED_WIDTH : MIN_WIDTH;
  const drag = useRef<{ id: number; x: number; width: number; current: number } | null>(null);
  const fit = (next: number) => Math.max(narrowest, normalize(next));

  function commit(next: number) {
    if (collapsible) state.setWidth(next);
    else state.resize(next);
    setLiveWidth(null);
  }

  return (
    <>
      <aside
        id={storageKey}
        aria-label={label}
        inert={collapsed}
        style={
          {
            "--sidebar-width": `${width}px`,
            "--sidebar-content-width": `${liveWidth ?? expandedWidth}px`,
          } as React.CSSProperties
        }
        className={cn(
          "relative shrink-0 bg-bg-alt/20 md:w-[var(--sidebar-width)]",
          // Dragging follows the pointer; opening and closing slide.
          liveWidth === null && cn("md:transition-[width]", SLIDE),
          collapsed
            ? "hidden md:block md:overflow-hidden"
            : "w-full border-b border-border md:border-b-0 md:border-r",
        )}
      >
        {/* Keeps its width while the sidebar slides, so the content doesn't reflow. */}
        <div className="max-h-48 overflow-hidden md:h-full md:max-h-none md:w-[var(--sidebar-content-width)]">
          {children}
        </div>
        <div
          role="separator"
          aria-label={`Resize ${label}`}
          aria-orientation="vertical"
          aria-valuemin={narrowest}
          aria-valuemax={MAX_WIDTH}
          aria-valuenow={width}
          tabIndex={0}
          className={cn(
            "absolute -right-1 top-0 z-10 hidden h-full w-2 cursor-col-resize touch-none outline-none hover:bg-primary/15 focus-visible:bg-primary/20",
            !collapsed && "md:block",
          )}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { id: event.pointerId, x: event.clientX, width, current: width };
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (!start || start.id !== event.pointerId) return;
            start.current = fit(start.width + event.clientX - start.x);
            if (start.current === COLLAPSED_WIDTH) {
              commit(COLLAPSED_WIDTH);
              drag.current = null;
            } else {
              setLiveWidth(start.current);
            }
          }}
          onPointerUp={() => {
            if (drag.current) commit(drag.current.current);
            drag.current = null;
          }}
          onPointerCancel={() => {
            drag.current = null;
            setLiveWidth(null);
          }}
          onLostPointerCapture={() => {
            drag.current = null;
            setLiveWidth(null);
          }}
          onDoubleClick={() => {
            if (collapsible) commit(collapsed ? expandedWidth : COLLAPSED_WIDTH);
          }}
          onKeyDown={(event) => {
            const keys = [
              "ArrowLeft",
              "ArrowRight",
              "Home",
              "End",
              ...(collapsible ? ["Enter"] : []),
            ];
            if (keys.includes(event.key)) {
              event.preventDefault();
              commit(
                event.key === "Home"
                  ? narrowest
                  : event.key === "End"
                    ? MAX_WIDTH
                    : event.key === "Enter"
                      ? collapsed
                        ? expandedWidth
                        : COLLAPSED_WIDTH
                      : collapsed && event.key === "ArrowRight"
                        ? MIN_WIDTH
                        : fit(width + (event.key === "ArrowLeft" ? -24 : 24)),
              );
            }
          }}
        />
      </aside>
    </>
  );
}
