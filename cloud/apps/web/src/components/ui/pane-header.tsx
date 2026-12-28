import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * The slim bar at the top of a pane (a chat, a trace, a dashboard beside the
 * chat, the model's pages): one height (44px) and one set of paddings, so panes read
 * as one family. A title goes first in `text-base font-semibold`; actions go
 * last, as ghost icon buttons (`size-8`, 16px icons), with Close at the end.
 */
export const PANE_HEADER = "flex h-11 shrink-0 items-center gap-2 border-b border-border px-3";

export function PaneHeader({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="pane-header" className={cn(PANE_HEADER, className)} {...props} />;
}
