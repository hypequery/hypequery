"use client";

import { useRef, useState, type ReactNode, type RefObject } from "react";
import { setLocalStorageItem, useLocalStorageItem } from "@/lib/client/browser-state";
import { cn } from "@/lib/utils";

const MIN = 30;
const MAX = 70;
const clamp = (value: number) => Math.max(MIN, Math.min(MAX, value));

/** A width kept for this pane key, or the default; never outside 30–70%. */
function storedWidth(value: string | null, fallback: number) {
  const parsed = value === null ? Number.NaN : Number(value);
  return Number.isFinite(parsed) ? clamp(parsed) : fallback;
}

/**
 * Two panes side by side with a draggable, keyboard-resizable divider: the
 * first pane takes 30–70% of the width. With `storageKey`, the width is kept
 * in localStorage per key, so it survives a reload. Below the breakpoint the
 * panes stack and the divider hides. Used by the draft workspace (chat and
 * review) and Production chat's side pane (dashboard and trace).
 */
export function ResizablePanes({
  first,
  second,
  split,
  labels,
  storageKey,
  defaultWidth = 45,
  breakpoint = "md",
  secondClassName,
}: {
  first: ReactNode;
  second: ReactNode;
  /** Off: only one pane shows, `second` when given, else `first`. */
  split: boolean;
  labels: { readonly first: string; readonly second: string; readonly separator: string };
  /** Where the width is kept; unkept without it. */
  storageKey?: string;
  /** The first pane's width, in percent, before anyone resizes it. */
  defaultWidth?: number;
  /** Below this the panes stack. */
  breakpoint?: "md" | "lg";
  secondClassName?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const kept = useLocalStorageItem(storageKey ?? "");
  const [local, setLocal] = useState<number | null>(null);
  const width = local ?? (storageKey ? storedWidth(kept, defaultWidth) : defaultWidth);
  const setWidth = (next: number) => {
    const value = clamp(next);
    setLocal(value);
    if (storageKey) setLocalStorageItem(storageKey, String(Math.round(value)));
  };
  // Unsplit with a second pane: it alone shows (the draft workspace's narrow tabs).
  if (!split && second !== null && second !== undefined) return <>{second}</>;
  const row = breakpoint === "lg" ? "lg:flex-row" : "md:flex-row";
  // The first pane keeps its place in the tree whether or not the second shows, so opening
  // the second never remounts the first (a chat keeps its scroll and composer).
  return (
    <div ref={container} className={cn("flex min-h-0 min-w-0 flex-1 flex-col", row)}>
      <section
        aria-label={labels.first}
        style={split ? { flexBasis: `${width}%` } : undefined}
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
          split && (breakpoint === "lg" ? "lg:flex-none" : "md:flex-none"),
        )}
      >
        {first}
      </section>
      {split ? (
        <>
          <PaneDivider
            label={labels.separator}
            width={width}
            breakpoint={breakpoint}
            onWidth={setWidth}
            container={container}
          />
          <section
            aria-label={labels.second}
            className={cn(
              "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-t border-border",
              breakpoint === "lg" ? "lg:border-t-0" : "md:border-t-0",
              secondClassName,
            )}
          >
            {second}
          </section>
        </>
      ) : null}
    </div>
  );
}

function PaneDivider({
  label,
  width,
  breakpoint,
  onWidth,
  container,
}: {
  label: string;
  width: number;
  breakpoint: "md" | "lg";
  onWidth: (width: number) => void;
  container: RefObject<HTMLDivElement | null>;
}) {
  const setWidth = onWidth;
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      aria-valuenow={Math.round(width)}
      className={cn(
        "hidden w-1.5 shrink-0 cursor-col-resize touch-none bg-border/50 hover:bg-accent/30 focus-visible:bg-accent/30 focus-visible:outline-none",
        breakpoint === "lg" ? "lg:block" : "md:block",
      )}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        setWidth(
          event.key === "Home"
            ? MIN
            : event.key === "End"
              ? MAX
              : width + (event.key === "ArrowLeft" ? -5 : 5),
        );
      }}
      onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const rect = container.current?.getBoundingClientRect();
        if (rect?.width) setWidth(((event.clientX - rect.left) / rect.width) * 100);
      }}
      onPointerUp={(event) => event.currentTarget.releasePointerCapture(event.pointerId)}
    />
  );
}
