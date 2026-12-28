"use client";

import { useId, type ReactNode } from "react";
import { isDefaultTheme, themeCss, type DashboardThemeInput } from "@/lib/dashboards/theme";
import { cn } from "@/lib/utils";

/**
 * Applies the project's dashboard theme to everything inside: sets
 * `--chart-1` … `--chart-8` for both schemes with a scoped stylesheet, so it
 * follows the app's `.dark` switch without a re-render. A `page` scope puts
 * the colours on `body` while it is mounted, so dialogs and popovers
 * portalled out of it (the tile editor's preview) use them too; any other
 * scope colours only what it wraps, always writing its palette so a preview
 * inside a themed page still shows its own. `display: contents` by default,
 * so wrapping never changes layout.
 */
export function DashboardThemeScope({
  theme,
  page = false,
  className,
  children,
}: {
  theme: DashboardThemeInput | null | undefined;
  /** The whole page's theme, reaching portalled content too. */
  page?: boolean;
  className?: string;
  children: ReactNode;
}) {
  // `useId` never yields `"` or `\`, the only characters a quoted attribute selector must escape.
  const id = useId().replace(/["\\]/g, "");
  const selector = page
    ? `body:has([data-dashboard-theme="${id}"])`
    : `[data-dashboard-theme="${id}"]`;
  const css = theme && !(page && isDefaultTheme(theme)) ? themeCss(theme, selector) : null;
  return (
    <div data-dashboard-theme={id} className={cn(className ?? "contents")}>
      {css ? <style>{css}</style> : null}
      {children}
    </div>
  );
}
