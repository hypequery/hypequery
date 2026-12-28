// @vitest-environment jsdom
import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { orders } from "@/components/datasets/model-table.fixtures";

// The app router follows history updates; this stands in for it.
const HISTORY_EVENT = "test:history";
const subscribe = (notify: () => void) => {
  window.addEventListener(HISTORY_EVENT, notify);
  return () => window.removeEventListener(HISTORY_EVENT, notify);
};
vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () =>
    new URLSearchParams(useSyncExternalStore(subscribe, () => window.location.search)),
}));

import { DataModelTable } from "./data-model-table";
import {
  modelPageFromParams,
  modelPageSearch,
  resolveModelPage,
  type ModelViewOption,
} from "./model-navigation";
import { useModelNavigation } from "./use-model-navigation";

const customers = { ...orders, name: "customers" };
const datasets = [orders, customers] as never as (typeof orders)[];
const VIEWS: ModelViewOption[] = [
  { view: "diagram" },
  { view: "documents" },
  { view: "code", unavailable: "Code view is for models deployed from code." },
];

function Model() {
  const { requested, navigate, hrefFor } = useModelNavigation();
  const page = resolveModelPage({ requested, datasets, views: VIEWS });
  return (
    <DataModelTable
      datasets={datasets}
      versionLabel="Production"
      codeManaged={false}
      page={page}
      onNavigate={navigate}
      hrefFor={hrefFor}
      views={VIEWS}
      viewContent={page && page.view !== "dataset" ? <p>{page.view} page</p> : null}
    />
  );
}

const open = (url: string) => {
  window.history.replaceState(null, "", url);
  window.dispatchEvent(new Event(HISTORY_EVENT));
};
const sidebar = () => screen.getByRole("complementary", { name: "Data model sidebar" });
const section = (name: RegExp | string) =>
  within(sidebar()).getByRole("button", { name, expanded: undefined });
const expanded = (name: RegExp | string) => section(name).getAttribute("aria-expanded");
const heading = () => screen.getByRole("heading", { level: 2 }).textContent;

beforeEach(() => {
  const push = window.history.pushState.bind(window.history);
  vi.spyOn(window.history, "pushState").mockImplementation((...args) => {
    push(...args);
    window.dispatchEvent(new Event(HISTORY_EVENT));
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("the Data model's URLs", () => {
  it("names each page in the search, keeping the draft and deployment", () => {
    const current = new URLSearchParams("draft=d1&deployment=abc&view=code&file=src%2Fa.ts");
    expect(
      modelPageSearch(current, { view: "dataset", dataset: "orders", tab: "dimensions" }),
    ).toBe("draft=d1&deployment=abc&dataset=orders&tab=dimensions");
    expect(modelPageSearch(current, { view: "diagram" })).toBe(
      "draft=d1&deployment=abc&view=diagram",
    );
    expect(modelPageSearch(current, { view: "documents", doc: "glossary" })).toBe(
      "draft=d1&deployment=abc&view=documents&doc=glossary",
    );
    // The code page keeps the file it shows.
    expect(modelPageSearch(current, { view: "code" })).toBe(
      "draft=d1&deployment=abc&file=src%2Fa.ts&view=code",
    );
  });

  it("reads each page back, including file links from before the sidebar", () => {
    const read = (search: string) => modelPageFromParams(new URLSearchParams(search));
    expect(read("draft=d1")).toBeNull();
    expect(read("dataset=orders")).toEqual({ view: "dataset", dataset: "orders", tab: "measures" });
    // The Access & limits page is gone: its old links open Measures.
    expect(read("dataset=orders&tab=access")).toEqual({
      view: "dataset",
      dataset: "orders",
      tab: "measures",
    });
    expect(read("view=documents")).toEqual({ view: "documents", doc: "business" });
    expect(read("file=src%2Fa.ts")).toEqual({ view: "code" });
    // The Diagram was the Canvas: its old links still open it.
    expect(read("view=diagram")).toEqual({ view: "diagram" });
    expect(read("view=canvas")).toEqual({ view: "diagram" });
  });

  it("falls back to the first dataset's measures for a page this model doesn't have", () => {
    const resolve = (search: string) =>
      resolveModelPage({
        requested: modelPageFromParams(new URLSearchParams(search)),
        datasets,
        views: VIEWS,
      });
    const first = { view: "dataset", dataset: "orders", tab: "measures" };
    expect(resolve("")).toEqual(first);
    expect(resolve("dataset=gone")).toEqual(first);
    // Code is unavailable for this model, so its link opens the default page.
    expect(resolve("view=code")).toEqual(first);
  });
});

describe("the Data model sidebar", () => {
  it("is one tree: sections expand in place, several at once, and pages are links", async () => {
    const user = userEvent.setup();
    open("/datasets?draft=d1&view=canvas");
    render(<Model />);
    const top = within(sidebar());
    // The model-wide pages, then the datasets under their heading; no Back row anywhere.
    expect(top.getByText("Datasets")).toBeTruthy();
    expect(top.queryByRole("button", { name: /^Back/ })).toBeNull();
    // An old Canvas link opens the Diagram.
    expect(top.getByRole("link", { name: "Diagram" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByText("diagram page")).toBeTruthy();
    expect(top.queryByText("Canvas")).toBeNull();
    // Code is locked for this model: not a link, a lock at the far right, why on focus.
    const code = top.getByRole("button", { name: "Code" });
    expect(code.getAttribute("aria-disabled")).toBe("true");
    expect(code.lastElementChild?.previousElementSibling?.tagName.toLowerCase()).toBe("svg");
    expect(code.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(code.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Code view is for models deployed from code.",
    );
    expect(top.queryByRole("link", { name: "Code" })).toBeNull();
    await user.click(code);
    expect(window.location.search).toBe("?draft=d1&view=canvas");

    // Every section starts closed off the open page; a section's button expands it in place.
    expect(expanded(/^customers/)).toBe("false");
    expect(expanded("Documents")).toBe("false");
    expect(top.queryByRole("link", { name: /^Relationships/ })).toBeNull();
    const pushes = vi.mocked(window.history.pushState).mock.calls.length;
    await user.click(section(/^customers/));
    expect(expanded(/^customers/)).toBe("true");
    // Expanding opens no page.
    expect(vi.mocked(window.history.pushState).mock.calls.length).toBe(pushes);
    expect(screen.getByText("diagram page")).toBeTruthy();
    // Several sections may be open at once.
    await user.click(section("Documents"));
    expect(expanded(/^customers/)).toBe("true");
    expect(expanded("Documents")).toBe("true");

    // A dataset's page: its own URL, keeping the draft.
    const relationships = within(top.getByRole("list", { name: "customers" })).getByRole("link", {
      name: /^Relationships/,
    });
    expect(relationships.getAttribute("href")).toBe(
      "/datasets?draft=d1&dataset=customers&tab=relationships",
    );
    await user.click(relationships);
    expect(window.location.search).toBe("?draft=d1&dataset=customers&tab=relationships");
    expect(heading()).toBe("Relationships");
    expect(relationships.getAttribute("aria-current")).toBe("page");

    // Collapsing the open page's section leaves the page as it is, and says it's in there.
    await user.click(section(/^customers/));
    expect(expanded(/^customers/)).toBe("false");
    expect(heading()).toBe("Relationships");
    expect(section(/^customers/).className).toContain("text-foreground");
    await user.click(section(/^customers/));

    // Documents' pages.
    await user.click(top.getByRole("link", { name: "Glossary" }));
    expect(window.location.search).toBe("?draft=d1&view=documents&doc=glossary");
    expect(screen.getByText("documents page")).toBeTruthy();
  }, 15000);

  it("opens a deep link on its page with its section expanded, and follows the URL", () => {
    open("/datasets?dataset=customers&tab=dimensions");
    render(<Model />);
    expect(expanded(/^customers/)).toBe("true");
    expect(expanded(/^orders/)).toBe("false");
    expect(heading()).toBe("Dimensions");
    expect(
      within(screen.getByRole("list", { name: "customers" }))
        .getByRole("link", { name: /^Dimensions/ })
        .getAttribute("aria-current"),
    ).toBe("page");
    // As the browser's Back would: the new page's section opens too, and the old one stays.
    act(() => open("/datasets?view=documents&doc=glossary"));
    expect(expanded("Documents")).toBe("true");
    expect(expanded(/^customers/)).toBe("true");
    expect(screen.getByText("documents page")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Glossary" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  it("is never collapsible on the Data model's route", () => {
    window.localStorage.setItem("hypequery-sidebar-collapsed", "true");
    open("/datasets?dataset=orders");
    render(<Model />);
    expect(sidebar().hasAttribute("inert")).toBe(false);
    expect(screen.getByRole("separator").getAttribute("aria-valuemin")).toBe("160");
    window.localStorage.removeItem("hypequery-sidebar-collapsed");
  });

  it("keeps its own place where the page has no URL, e.g. beside the chat", async () => {
    const user = userEvent.setup();
    open("/chat?draft=d1");
    render(<Model />);
    expect(expanded(/^orders/)).toBe("true");
    // Buttons, not links: nothing here changes the chat's URL.
    await user.click(screen.getByRole("button", { name: /^Custom filters/ }));
    expect(heading()).toBe("Custom filters");
    await user.click(section(/^customers/));
    await user.click(
      within(screen.getByRole("list", { name: "customers" })).getByRole("button", {
        name: /^Measures/,
      }),
    );
    expect(heading()).toBe("Measures");
    expect(window.location.search).toBe("?draft=d1");
    expect(window.history.pushState).not.toHaveBeenCalled();
  }, 15000);
});
