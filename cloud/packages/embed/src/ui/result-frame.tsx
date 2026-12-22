"use client";
import { useState, type CSSProperties, type ReactNode } from "react";
import { RiLoader4Line as Spinner } from "@remixicon/react";
import { cn } from "./utils";
import { useOptionalQueryStore } from "./query-store";

/**
 * How every chart shows a query that runs again (an edit, a filter, a page,
 * a refresh): the result it has stays where it is, dimmed under a small
 * spinner, and the new one replaces it in a single swap. Only the very first
 * load shows a skeleton; a failed rerun keeps the old chart and says so
 * underneath. Cards, tiles, the tile editor's preview and the embed share it.
 */

/**
 * The latest result, kept while the next one loads or after it fails, so a
 * chart never goes blank between two results. `keyOf` lists what makes two
 * results differ (e.g. the rows and the chart), each compared with
 * `Object.is`; a result that differs replaces the kept one. A new query
 * store (someone else, or new page filters) drops it: what was fetched for
 * the old one is never shown while the new one loads, or after it fails.
 */
export function useKeptResult<T>(
  result: T | null,
  keyOf: (result: T) => readonly unknown[],
): T | null {
  const store = useOptionalQueryStore();
  const [kept, setKept] = useState<{
    readonly result: T;
    readonly key: readonly unknown[];
    readonly store: object | null;
  } | null>(null);
  if (result !== null) {
    const key = keyOf(result);
    const same =
      kept !== null &&
      kept.store === store &&
      kept.key.length === key.length &&
      kept.key.every((part, index) => Object.is(part, key[index]));
    if (!same) setKept({ result, key, store });
    return result;
  }
  return kept?.store === store ? kept.result : null;
}

/**
 * A shown result: dimmed, unclickable and under a spinner while `loading`, with
 * `error` beneath it when its rerun failed. The children keep their place in
 * the tree in every state, so the chart is never remounted (and never draws
 * itself in again) by loading.
 */
export function ResultFrame({
  loading,
  error,
  className,
  style,
  children,
}: {
  readonly loading: boolean;
  /** Why the latest run failed, shown under the result it kept. */
  readonly error?: ReactNode;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-slot="result-frame"
      data-state={loading ? "loading" : "ready"}
      aria-busy={loading || undefined}
      className={cn("relative", className)}
      style={style}
    >
      <div
        data-slot="result-content"
        className={cn(
          // A quick rerun never visibly dims: the fade starts after a beat.
          "transition-opacity duration-200",
          loading ? "pointer-events-none opacity-45 delay-150" : "opacity-100",
        )}
      >
        {children}
      </div>
      {loading ? (
        <div
          role="status"
          aria-label="Updating"
          data-slot="result-updating"
          className="hq-appear pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <span className="flex size-7 items-center justify-center rounded-full border border-border bg-card shadow-sm">
            <Spinner aria-hidden className="size-4 animate-spin text-muted-foreground" />
          </span>
        </div>
      ) : null}
      {error && !loading ? error : null}
    </div>
  );
}
