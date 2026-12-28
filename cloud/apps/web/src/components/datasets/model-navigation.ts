import type { DraftDocument } from "@/lib/semantic-draft/documents/document-writes";

/** A dataset's own pages, in the order the sidebar lists them under it. */
export const DATASET_PAGES = [
  { value: "measures", label: "Measures" },
  { value: "dimensions", label: "Dimensions" },
  { value: "filters", label: "Custom filters" },
  { value: "relationships", label: "Relationships" },
] as const;
export type DatasetPageId = (typeof DATASET_PAGES)[number]["value"];

/** The model's documents, the pages under Documents. */
export const DOCUMENT_PAGES = [
  { value: "business", label: "Business context" },
  { value: "glossary", label: "Glossary" },
] as const satisfies readonly { value: DraftDocument; label: string }[];

/**
 * One page of the Data model. Each has its own URL on /datasets:
 * `?dataset=orders&tab=measures`, `?view=diagram`, `?view=documents&doc=glossary`
 * and `?view=code&file=…`. Links from before the Diagram was named (`?view=canvas`) open it.
 */
export type ModelPage =
  | { view: "dataset"; dataset: string; tab: DatasetPageId }
  | { view: "diagram" }
  | { view: "documents"; doc: DraftDocument }
  | { view: "code" };

/** The model-wide pages above the dataset list, besides the datasets themselves. */
export type ModelViewId = Exclude<ModelPage["view"], "dataset">;
/** A model-wide page the sidebar offers; `unavailable` shows it disabled, saying why. */
export type ModelViewOption = { view: ModelViewId; unavailable?: string };

/** The search parameters that say which page is open; the rest (draft, deployment) are kept. */
const PAGE_PARAMS = ["view", "dataset", "tab", "doc", "file"] as const;

const isDatasetPage = (value: string | null): value is DatasetPageId =>
  DATASET_PAGES.some((page) => page.value === value);
const isDocument = (value: string | null): value is DraftDocument =>
  DOCUMENT_PAGES.some((page) => page.value === value);

/** The page a URL asks for, or null when it names none (the model's default page). */
export function modelPageFromParams(params: Pick<URLSearchParams, "get">): ModelPage | null {
  const view = params.get("view");
  if (view === "diagram" || view === "canvas") return { view: "diagram" };
  if (view === "documents") {
    const doc = params.get("doc");
    return { view: "documents", doc: isDocument(doc) ? doc : "business" };
  }
  // A file link from before the sidebar (`?file=…`) still opens the code.
  if (view === "code" || (!view && params.get("file") !== null)) return { view: "code" };
  const dataset = params.get("dataset");
  if (dataset) {
    const tab = params.get("tab");
    return { view: "dataset", dataset, tab: isDatasetPage(tab) ? tab : "measures" };
  }
  return null;
}

/** `current`'s search with `page` in place of whichever page it named. */
export function modelPageSearch(current: Pick<URLSearchParams, "toString">, page: ModelPage) {
  const next = new URLSearchParams(current.toString());
  // The code page keeps its file; any other page drops it.
  for (const name of PAGE_PARAMS) if (!(page.view === "code" && name === "file")) next.delete(name);
  if (page.view === "dataset") {
    next.set("dataset", page.dataset);
    next.set("tab", page.tab);
  } else {
    next.set("view", page.view);
    if (page.view === "documents") next.set("doc", page.doc);
  }
  return next.toString();
}

/** Two pages are the same page. */
export function sameModelPage(a: ModelPage, b: ModelPage) {
  return modelPageSearch(new URLSearchParams(), a) === modelPageSearch(new URLSearchParams(), b);
}

/**
 * The page to show: the one asked for when this model has it, otherwise
 * `fallback`, or the first dataset's measures.
 */
export function resolveModelPage({
  requested,
  datasets,
  views,
  fallback,
}: {
  requested: ModelPage | null;
  datasets: readonly { readonly name: string }[];
  views: readonly ModelViewOption[];
  fallback?: ModelPage;
}): ModelPage | null {
  const offered = (page: ModelPage | null | undefined): page is ModelPage => {
    if (!page) return false;
    if (page.view === "dataset") return datasets.some((dataset) => dataset.name === page.dataset);
    return views.some((option) => option.view === page.view && !option.unavailable);
  };
  if (offered(requested)) return requested;
  if (offered(fallback)) return fallback;
  const first = datasets[0]?.name;
  if (first) return { view: "dataset", dataset: first, tab: "measures" };
  // No datasets yet: the documents (written from the first conversation), else what there is.
  if (views.some((option) => option.view === "documents" && !option.unavailable))
    return { view: "documents", doc: "business" };
  const view = views.find((option) => !option.unavailable)?.view;
  return view === "diagram" || view === "code" ? { view } : null;
}
