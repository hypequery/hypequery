import { cn } from "@/lib/utils";

/** Horizontal page gutter shared by every dataset route, loaded or loading. */
export const DATASET_PAGE_PADDING_X = "px-4";
/**
 * The pane beside the Data model's sidebar: a page that scrolls (a dataset's
 * fields, a document), one that fills it (the code), or the full-bleed canvas.
 */
export function modelPaneClass(kind: "scroll" | "fill" | "bleed" = "scroll") {
  return cn(
    "flex min-h-0 min-w-0 flex-1 flex-col",
    kind === "bleed"
      ? "overflow-hidden"
      : cn(
          "py-4 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          DATASET_PAGE_PADDING_X,
          kind === "scroll"
            ? "overflow-auto overscroll-contain [scrollbar-gutter:stable]"
            : "overflow-hidden",
        ),
  );
}
