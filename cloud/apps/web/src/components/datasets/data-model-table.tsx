"use client";
import { useMemo, useState, type ReactNode } from "react";
import type { AnyDataset } from "@/lib/contracts";
import { RiLockLine as Lock } from "@remixicon/react";
import { modelPaneClass } from "./data-model-layout";
import { DatasetDetail, datasetPageCounts } from "./dataset-detail";
import { ModelNavigationMenu } from "./model-menu";
import { ModelSidebar } from "./model-sidebar";
import { resolveModelPage, type ModelPage, type ModelViewOption } from "./model-navigation";

/** Code-managed models explain where their source is edited. */
function CodeManagedNotice({ versionLabel }: { versionLabel: string }) {
  return (
    <div role="note" className="shrink-0 border-b border-border bg-bg-alt px-4 py-2.5">
      <p className="flex items-center gap-2 text-base text-foreground">
        <Lock aria-hidden className="size-3.5 shrink-0 text-text-dim" />
        <span>
          {versionLabel} is managed by code. Change it in your TypeScript project and run{" "}
          <code className="font-mono">hypequery deploy</code>.
        </span>
      </p>
    </div>
  );
}

/**
 * The Data model: a sidebar tree of its pages and datasets, beside the
 * open page. Published and code views are read-only; the draft
 * editor supplies editable fields. Without `page` it keeps its own place,
 * e.g. in a dialog.
 */
export function DataModelTable({
  sidebarFooter,
  datasets,
  versionLabel,
  codeManaged,
  draft,
  page: controlledPage,
  onNavigate,
  hrefFor,
  views = [],
  viewContent,
  measureContent,
  dimensionContent,
  filterContent,
  filterCount,
  dimensionCount,
  measureCount,
  datasetActions,
  navigation = "sidebar",
}: {
  /** A sidebar, or a button with a popover where space is tight (beside the chat). */
  navigation?: "sidebar" | "menu";
  measureContent?: ReactNode;
  dimensionContent?: ReactNode;
  filterContent?: ReactNode;
  filterCount?: number;
  dimensionCount?: number;
  measureCount?: number;
  /** Beside the open dataset's title, e.g. "Remove dataset". */
  datasetActions?: ReactNode;
  /** The open page, when the caller keeps it (e.g. in the URL). */
  page?: ModelPage | null;
  onNavigate?: (page: ModelPage) => void;
  /** Each page's URL, when pages have one. */
  hrefFor?: (page: ModelPage) => string;
  /** Under the sidebar's pages, e.g. Production's "Create a draft to edit". */
  sidebarFooter?: ReactNode;
  /** The model-wide pages offered above the datasets: Diagram, Documents, Code. */
  views?: readonly ModelViewOption[];
  /** The open model-wide page's content, e.g. the diagram or the project source. */
  viewContent?: ReactNode;
  draft?: { readonly name: string };
  datasets: readonly AnyDataset[];
  /** How the banner names this version, e.g. "Published 1a2b3c4d". */
  versionLabel: string;
  codeManaged: boolean;
}) {
  const [localPage, setLocalPage] = useState<ModelPage | null>(null);
  const page =
    controlledPage !== undefined
      ? controlledPage
      : resolveModelPage({ requested: localPage, datasets, views });
  const navigate = onNavigate ?? setLocalPage;
  const dataset =
    page?.view === "dataset" ? datasets.find((item) => item.name === page.dataset) : undefined;

  // Every dataset's counts; the open one's from its editor, when it has one.
  const counts = useMemo(
    () =>
      Object.fromEntries(
        datasets.map((item) => [
          item.name,
          datasetPageCounts(
            item,
            item === dataset
              ? { measures: measureCount, dimensions: dimensionCount, filters: filterCount }
              : {},
          ),
        ]),
      ),
    [datasets, dataset, measureCount, dimensionCount, filterCount],
  );

  let content: ReactNode;
  if (page?.view === "diagram")
    content = <div className={modelPaneClass("bleed")}>{viewContent}</div>;
  else if (page?.view === "code")
    content = <div className={modelPaneClass("fill")}>{viewContent}</div>;
  else
    content = (
      <div
        role="region"
        aria-label="Data Model scroll area"
        tabIndex={0}
        className={modelPaneClass("scroll")}
      >
        {dataset && page?.view === "dataset" ? (
          <DatasetDetail
            key={dataset.name}
            dataset={dataset}
            tab={page.tab}
            measureContent={measureContent}
            dimensionContent={dimensionContent}
            filterContent={filterContent}
            actions={datasetActions}
          />
        ) : page?.view === "documents" ? (
          viewContent
        ) : (
          <p className="py-8 text-center text-base text-muted-foreground">
            This version has no datasets.
          </p>
        )}
      </div>
    );

  const nav = {
    ...(sidebarFooter ? { footer: sidebarFooter } : {}),
    datasets,
    page,
    views,
    counts,
    onNavigate: navigate,
    hrefFor,
  };
  const menu = navigation === "menu";
  return (
    <div
      className={
        menu
          ? "flex min-h-0 flex-1 flex-col overflow-hidden"
          : "flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row"
      }
    >
      {menu ? <ModelNavigationMenu {...nav} /> : <ModelSidebar {...nav} />}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!draft && codeManaged ? <CodeManagedNotice versionLabel={versionLabel} /> : null}
        {content}
      </div>
    </div>
  );
}
