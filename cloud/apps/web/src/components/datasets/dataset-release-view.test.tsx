// @vitest-environment jsdom
import { useSyncExternalStore } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { DatasetWorkspace } from "@/lib/datasets/overview";
import { orders } from "@/components/datasets/model-table.fixtures";

const HISTORY_EVENT = "test:history";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
  usePathname: () => window.location.pathname,
  useSearchParams: () =>
    new URLSearchParams(
      useSyncExternalStore(
        (notify) => {
          window.addEventListener(HISTORY_EVENT, notify);
          return () => window.removeEventListener(HISTORY_EVENT, notify);
        },
        () => window.location.search,
      ),
    ),
}));
vi.mock("@/components/ui/read-only-code-editor", () => ({
  ReadOnlyCodeEditor: ({ value }: { value: string }) => <pre>{value}</pre>,
}));

import { CODE_UNAVAILABLE, DatasetReleaseView } from "./dataset-release-view";

// The canvas measures its viewport.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const customers = { ...orders, name: "customers" };
const release = (releaseSource: "code" | "chat") =>
  ({
    target: { project: "acme:analytics", environment: "production" },
    activeReleaseIdentity: "a".repeat(64),
    activeRevision: 1,
    releases: [],
    requestedReleaseNotFound: false,
    hasOperationInProgress: false,
    viewing: {
      releaseIdentity: "a".repeat(64),
      isLive: true,
      wasActive: true,
      releaseSource,
      datasetNames: ["orders", "customers"],
      datasets: [orders, customers],
      source:
        releaseSource === "code"
          ? {
              entrypoint: "cloud.ts",
              files: [{ path: "cloud.ts", byteLength: 21, contents: "export default cloud;" }],
            }
          : null,
    },
  }) as unknown as DatasetWorkspace;

const open = (url: string) => {
  window.history.replaceState(null, "", url);
  window.dispatchEvent(new Event(HISTORY_EVENT));
};
const sidebar = () => within(screen.getByRole("complementary", { name: "Data model sidebar" }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("the Published Data model", () => {
  it("opens a code-deployed model's code from its URL, as a top-level page", () => {
    open("/datasets?view=code&file=cloud.ts");
    render(<DatasetReleaseView workspace={release("code")} canManage />);
    expect(screen.getByText("export default cloud;")).toBeTruthy();
    const sidebar = within(screen.getByRole("complementary", { name: "Data model sidebar" }));
    expect(sidebar.getByRole("link", { name: "Code" }).getAttribute("aria-current")).toBe("page");
    // The datasets' sections stay closed off their pages.
    expect(sidebar.getByRole("button", { name: /^orders/ }).getAttribute("aria-expanded")).toBe(
      "false",
    );
  });

  it("offers Code only to models deployed from code, locked with why on hover", () => {
    open("/datasets?view=code");
    render(<DatasetReleaseView workspace={release("chat")} canManage />);
    // Its link falls back to the first dataset's page.
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Measures");
    const code = sidebar().getByRole("button", { name: "Code" });
    expect(code.getAttribute("aria-disabled")).toBe("true");
    expect(code.hasAttribute("data-locked")).toBe(true);
    expect(code.querySelector("svg")).toBeTruthy();
    expect(document.getElementById(code.getAttribute("aria-describedby")!)?.textContent).toBe(
      CODE_UNAVAILABLE,
    );
    expect(sidebar().queryByRole("link", { name: "Code" })).toBeNull();
    expect(screen.queryByText("export default cloud;")).toBeNull();
    expect(CODE_UNAVAILABLE).toContain("deployed from code");
  });

  it("opens a dataset's details over the Diagram without leaving it, previewing 20 rows", async () => {
    const push = window.history.pushState.bind(window.history);
    vi.spyOn(window.history, "pushState").mockImplementation((...args) => {
      push(...args);
      window.dispatchEvent(new Event(HISTORY_EVENT));
    });
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
      Response.json({
        rows: [{ status: "paid" }, { status: "refunded" }],
        page: { offset: 0, limit: 20, hasMore: false },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    // An old Canvas link opens the Diagram.
    open("/datasets?view=canvas");
    render(<DatasetReleaseView workspace={release("chat")} canManage />);
    expect(sidebar().getByRole("link", { name: "Diagram" }).getAttribute("aria-current")).toBe(
      "page",
    );
    // Nothing runs until a dataset is opened.
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^Customers: .*Select dataset\./ }));

    // Still on the Diagram: the URL is the same, and the details rise over it.
    expect(window.location.search).toBe("?view=canvas");
    expect(window.history.pushState).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "Data model diagram" })).toBeTruthy();
    const panel = within(screen.getByRole("region", { name: "customers details" }));
    expect(panel.getByRole("heading", { level: 2 }).textContent).toBe("customers");
    expect(panel.getByRole("region", { name: "Measures" }).textContent).toContain("Revenue");
    expect(panel.getByRole("region", { name: "Dimensions" })).toBeTruthy();
    expect(panel.getByRole("region", { name: "Relationships" })).toBeTruthy();

    // One query, as dashboard tables run: on the server, a table over its first dimensions.
    expect(await panel.findByText("refunded")).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/dashboards/tiles/query");
    const body = JSON.parse(String(init?.body));
    expect(body.tile.dataset).toBe("customers");
    expect(body.tile.chart.type).toBe("table");
    expect(body.tile.query.limit).toBe(20);
    expect(body.tile.query.dimensions.length).toBeGreaterThan(0);

    // Esc puts it away; the close button too.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "customers details" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Customers: .*Select dataset\./ }));
    fireEvent.click(screen.getByRole("button", { name: "Close customers details" }));
    expect(screen.queryByRole("region", { name: "customers details" })).toBeNull();

    // "Open dataset" goes to its Measures.
    fireEvent.click(screen.getByRole("button", { name: /^Customers: .*Select dataset\./ }));
    fireEvent.click(screen.getByRole("button", { name: "Open dataset" }));
    expect(window.location.search).toBe("?dataset=customers&tab=measures");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Measures");
    vi.unstubAllGlobals();
  });

  it("shows fields only, not rows, for a version that isn't Production", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const workspace = release("chat");
    open("/datasets?view=diagram");
    render(
      <DatasetReleaseView
        workspace={{ ...workspace, viewing: { ...workspace.viewing!, isLive: false } }}
        canManage
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^Customers: .*Select dataset\./ }));
    const panel = within(screen.getByRole("region", { name: "customers details" }));
    expect(panel.getByText(/Rows preview on Production/)).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
