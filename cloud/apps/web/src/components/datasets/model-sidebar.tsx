"use client";
import type { ReactNode } from "react";
import type { ProtocolDatasetSource } from "@hypequery/protocol";
import { usePathname } from "next/navigation";
import { MODEL_SIDEBAR_KEY } from "@/lib/client/workspace-sidebars";
import { ResizableSidebar } from "@/components/ui/resizable-sidebar";
import { SidebarNavigation, type SidebarNavigationItem } from "@/components/ui/content-sidebar";
import { DatabaseBadge } from "./database-badge";
import {
  DATASET_PAGES,
  DOCUMENT_PAGES,
  type DatasetPageId,
  type ModelPage,
  type ModelViewOption,
} from "./model-navigation";
import { DATA_MODEL_PATH } from "./use-model-navigation";

export const VIEW_LABELS = { diagram: "Diagram", documents: "Documents", code: "Code" } as const;

const count = (value: number | undefined) =>
  value === undefined ? null : <span className="shrink-0 text-text-dim">{value}</span>;

/** What the Data model's navigation shows and does, in the sidebar or the menu. */
export type ModelNavigation = {
  datasets: readonly { readonly name: string; readonly source: ProtocolDatasetSource }[];
  /** The open page; null when the model has nothing to show yet. */
  page: ModelPage | null;
  views: readonly ModelViewOption[];
  /** How many of each field every dataset has, beside its pages. */
  counts?: Readonly<Record<string, Partial<Record<DatasetPageId, number>>>>;
  onNavigate: (page: ModelPage) => void;
  /** Each page's URL, when pages have one. */
  hrefFor?: (page: ModelPage) => string;
  /** Under the pages: e.g. Production's "Create a draft to edit". */
  footer?: ReactNode;
};

/** The tree both the sidebar and the beside-the-chat menu show: pages, then datasets. */
export function modelNavigationItems({
  datasets,
  page,
  views,
  counts,
  onNavigate,
  hrefFor,
}: Pick<ModelNavigation, "datasets" | "page" | "views" | "counts" | "onNavigate" | "hrefFor">) {
  const go = (target: ModelPage) =>
    hrefFor
      ? { href: hrefFor(target), onSelect: () => onNavigate(target) }
      : { onSelect: () => onNavigate(target) };

  const items: SidebarNavigationItem[] = [
    ...views.map(({ view, unavailable }): SidebarNavigationItem => {
      const label = VIEW_LABELS[view];
      if (unavailable) return { id: view, label, unavailable };
      if (view === "documents")
        return {
          id: view,
          label,
          children: DOCUMENT_PAGES.map(({ value, label: pageLabel }) => ({
            id: `documents:${value}`,
            label: pageLabel,
            active: page?.view === "documents" && page.doc === value,
            ...go({ view: "documents", doc: value }),
          })),
        };
      return { id: view, label, active: page?.view === view, ...go({ view }) };
    }),
    ...datasets.map((dataset): SidebarNavigationItem => ({
      id: `dataset:${dataset.name}`,
      label: dataset.name,
      group: "Datasets",
      trailing: <DatabaseBadge source={dataset.source} inline />,
      children: DATASET_PAGES.map(({ value, label }) => ({
        id: `dataset:${dataset.name}:${value}`,
        label,
        active: page?.view === "dataset" && page.dataset === dataset.name && page.tab === value,
        trailing: count(counts?.[dataset.name]?.[value]),
        ...go({ view: "dataset", dataset: dataset.name, tab: value }),
      })),
    })),
  ];

  return items;
}

/**
 * The Data model's sidebar, one tree like Settings': the model-wide pages
 * (Diagram, Documents and its pages, Code), then the datasets, each
 * expanding to its own pages. The open page's section opens by itself.
 */
export function ModelSidebar({
  datasets,
  page,
  views,
  counts,
  onNavigate,
  hrefFor,
  footer,
}: ModelNavigation) {
  // On its own route the sidebar is how you move around the model, so it never collapses.
  const ownRoute = usePathname() === DATA_MODEL_PATH;
  const items = modelNavigationItems({ datasets, page, views, counts, onNavigate, hrefFor });
  return (
    <ResizableSidebar
      storageKey={MODEL_SIDEBAR_KEY}
      label="Data model sidebar"
      collapsible={!ownRoute}
    >
      <div className="flex h-full min-h-0 flex-col">
        <SidebarNavigation label="Data model" className="min-h-0 flex-1" items={items} />
        {footer ? <div className="shrink-0 border-t border-border px-3 py-3">{footer}</div> : null}
      </div>
    </ResizableSidebar>
  );
}
