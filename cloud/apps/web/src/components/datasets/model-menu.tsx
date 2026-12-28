"use client";
import { useState } from "react";
import { RiArrowDownSLine as ChevronDown } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { PaneHeader } from "@/components/ui/pane-header";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SidebarNavigation } from "@/components/ui/content-sidebar";
import { DATASET_PAGES, DOCUMENT_PAGES, type ModelPage } from "./model-navigation";
import { modelNavigationItems, VIEW_LABELS, type ModelNavigation } from "./model-sidebar";

/** Where the model is open, in words: "Diagram", "Documents · Glossary", "orders · Measures". */
export function modelPageLabel(page: ModelPage | null): string {
  if (!page) return "Data model";
  if (page.view === "documents") {
    const doc = DOCUMENT_PAGES.find((item) => item.value === page.doc)?.label;
    return doc ? `${VIEW_LABELS.documents} · ${doc}` : VIEW_LABELS.documents;
  }
  if (page.view === "dataset") {
    const tab = DATASET_PAGES.find((item) => item.value === page.tab)?.label;
    return tab ? `${page.dataset} · ${tab}` : page.dataset;
  }
  return VIEW_LABELS[page.view];
}

/**
 * The Data model's navigation as a button with a popover, for where it sits
 * beside the chat and a sidebar would take the space the page needs. The same
 * tree as the sidebar; picking a page closes it.
 */
export function ModelNavigationMenu({
  datasets,
  page,
  views,
  counts,
  onNavigate,
  hrefFor,
  footer,
}: ModelNavigation) {
  const [open, setOpen] = useState(false);
  const items = modelNavigationItems({
    datasets,
    page,
    views,
    counts,
    hrefFor,
    onNavigate: (target) => {
      onNavigate(target);
      setOpen(false);
    },
  });
  return (
    <PaneHeader data-slot="model-menu" className="justify-end">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Data model pages"
            className="max-w-full justify-between gap-2"
          >
            <span className="truncate">{modelPageLabel(page)}</span>
            <ChevronDown aria-hidden className="size-4 shrink-0 text-text-dim" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="max-h-[70vh] w-72 overflow-y-auto p-1.5">
          <SidebarNavigation label="Data model" items={items} />
          {footer ? <div className="border-t border-border px-2 pt-3 pb-1">{footer}</div> : null}
        </PopoverContent>
      </Popover>
    </PaneHeader>
  );
}
