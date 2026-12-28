// @vitest-environment jsdom
import { useState, useSyncExternalStore } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { validateMeasureEdits } from "@/lib/semantic-draft/edits/measure-edit";
import type { DocumentRequest } from "@/lib/semantic-draft/client/chat-events";
import type { DraftWorkingCopy } from "../use-draft-working-copy";

// The app router follows history updates; this stands in for it.
const HISTORY_EVENT = "test:history";
vi.mock("next/navigation", () => ({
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

import { DraftMeasureEditor } from "./draft-measure-editor";

const dataset = (name: string, dimension: string) => ({
  name,
  source: "orders",
  tenant: { kind: "not-required" as const },
  endpoint: {
    access: { kind: "authenticated" as const, roles: [], scopes: [] },
    tenant: { kind: "not-required" as const },
  },
  dimensions: [
    {
      name: dimension,
      type: "string" as const,
      source: { kind: "column" as const, column: "state" },
      filterable: true,
      groupable: true,
      label: dimension,
    },
  ],
  measures: [
    { name: "count", aggregation: "count" as const, field: "id", filters: [], label: "Count" },
  ],
  filters: [],
  relationships: [],
});
const contract = prepareProtocolDeploymentContract({
  kind: "hypequery-deployment",
  version: 2,
  datasets: [dataset("orders", "status"), dataset("customers", "segment")],
}).contract;
const initial: DraftState = {
  deploymentDraftId: "navigation",
  name: "Sales draft",
  revision: 1,
  draft: contract,
  savedContract: contract,
  everSaved: false,
  schema: {
    database: "analytics",
    truncated: false,
    tables: [
      {
        name: "orders",
        supported: true,
        comment: "",
        columns: [
          { name: "id", type: "UInt64", supported: true, comment: "" },
          { name: "state", type: "String", supported: true, comment: "" },
        ],
      },
    ],
  },
  businessProfile: { glossary: [{ term: "Churn", meaning: "Cancelled" }] },
  resetPhrase: "reset",
  managedBy: "chat",
  archived: false,
  canReset: false,
  gates: [],
  draftIdentity: null,
};

function Harness({ id, request = null }: { id: string; request?: DocumentRequest | null }) {
  const [state, setState] = useState({ ...initial, deploymentDraftId: id });
  const model = {
    state,
    setState,
    readOnly: false,
    busy: false,
    checking: false,
    reload: async () => {},
    setBusy: () => {},
  } as unknown as DraftWorkingCopy;
  return <DraftMeasureEditor model={model} onDirtyChange={() => {}} documentRequest={request} />;
}

const open = (url: string) => {
  window.history.replaceState(null, "", url);
  window.dispatchEvent(new Event(HISTORY_EVENT));
};
const sidebar = () => within(screen.getByRole("complementary", { name: "Data model sidebar" }));
/** The sidebar section a page is in: open, in the tree. */
const expanded = (name: string) =>
  sidebar()
    .getByRole("button", { name: new RegExp(`^${name}`) })
    .getAttribute("aria-expanded");
const pages = (section: string) => within(sidebar().getByRole("list", { name: section }));
beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});
beforeEach(() => {
  const push = window.history.pushState.bind(window.history);
  vi.spyOn(window.history, "pushState").mockImplementation((...args) => {
    push(...args);
    window.dispatchEvent(new Event(HISTORY_EVENT));
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, options?: RequestInit) => {
      const input = JSON.parse(String(options?.body));
      const result = validateMeasureEdits(
        initial.draft,
        initial.schema,
        input.dataset,
        input.measures,
        input.access,
        input.dimensions,
      );
      return Response.json(result, { status: result.ok ? 200 : 422 });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("the draft editor's sidebar", () => {
  it("opens a deep link on that dataset's page, editing that dataset", async () => {
    open("/datasets?draft=d1&dataset=customers&tab=dimensions");
    render(<Harness id="deep-link" />);
    expect(expanded("customers")).toBe("true");
    expect(expanded("orders")).toBe("false");
    expect(await screen.findByRole("table", { name: "Editable dimensions" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Options for dimension segment" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Options for dimension status" })).toBeNull();
  }, 15000);

  it("moves between datasets and their pages, and the editor follows", async () => {
    const user = userEvent.setup();
    open("/datasets?draft=d1");
    render(<Harness id="move" />);
    expect(expanded("orders")).toBe("true");
    // A draft has no code page.
    expect(screen.queryByRole("link", { name: "Code" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Code" })).toBeNull();
    await user.click(sidebar().getByRole("button", { name: /^customers/ }));
    await user.click(pages("customers").getByRole("link", { name: /^Dimensions/ }));
    expect(window.location.search).toBe("?draft=d1&dataset=customers&tab=dimensions");
    expect(
      await screen.findByRole("button", { name: "Options for dimension segment" }),
    ).toBeTruthy();
    // The browser's Back: the editor returns to orders with it.
    act(() => open("/datasets?draft=d1&dataset=orders&tab=dimensions"));
    expect(
      pages("orders")
        .getByRole("link", { name: /^Dimensions/ })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      await screen.findByRole("button", { name: "Options for dimension status" }),
    ).toBeTruthy();
  }, 15000);

  it("keeps a dataset with unsaved edits open, saying why", async () => {
    const user = userEvent.setup();
    open("/datasets?draft=d1&dataset=orders&tab=dimensions");
    render(<Harness id="unsaved" />);
    await user.click(await screen.findByRole("button", { name: "Options for dimension status" }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit dimension status" }));
    await user.type(screen.getByRole("textbox", { name: "Dimension label" }), " local");
    await user.click(sidebar().getByRole("button", { name: /^customers/ }));
    await user.click(pages("customers").getByRole("link", { name: /^Measures/ }));
    expect(screen.getByText(/discard the changes before selecting another dataset/)).toBeTruthy();
    expect(window.location.search).toBe("?draft=d1&dataset=orders&tab=dimensions");
    // A URL naming another dataset (e.g. the browser's Back) is held back the same way.
    act(() => open("/datasets?draft=d1&dataset=customers&tab=dimensions"));
    await waitFor(() =>
      expect(window.location.search).toBe("?draft=d1&dataset=orders&tab=dimensions"),
    );
    expect(
      (screen.getByRole("textbox", { name: "Dimension label" }) as HTMLInputElement).value,
    ).toBe("status local");
  }, 15000);

  it("shows the document a chat link asks for, again on each new request", async () => {
    const user = userEvent.setup();
    open("/datasets?draft=d1");
    const view = render(<Harness id="documents" />);
    view.rerender(<Harness id="documents" request={{ document: "glossary" }} />);
    expect(expanded("Documents")).toBe("true");
    expect(screen.getByRole("heading", { name: "Glossary" })).toBeTruthy();
    expect(window.location.search).toBe("?draft=d1&view=documents&doc=glossary");
    await user.click(screen.getByRole("link", { name: "Business context" }));
    expect(screen.getByRole("heading", { name: "Business context" })).toBeTruthy();
    view.rerender(<Harness id="documents" request={{ document: "glossary" }} />);
    expect(screen.getByRole("heading", { name: "Glossary" })).toBeTruthy();
  }, 15000);

  it("opens a dataset's fields over the Diagram, without leaving it or running rows", async () => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    open("/datasets?draft=d1&view=diagram");
    render(<Harness id="diagram" />);
    fireEvent.click(screen.getByRole("button", { name: /^Customers: .*Select dataset\./ }));
    const panel = within(screen.getByRole("region", { name: "customers details" }));
    expect(panel.getByRole("region", { name: "Dimensions" }).textContent).toContain("segment");
    // Production's tiles don't run a draft: fields only, and where rows preview.
    expect(panel.getByText(/Rows preview on Production/)).toBeTruthy();
    expect(window.location.search).toBe("?draft=d1&view=diagram");
    expect(window.history.pushState).not.toHaveBeenCalled();
    const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.includes("/tiles/"))).toBe(false);
    // Open dataset: its Measures, in the editor.
    fireEvent.click(panel.getByRole("button", { name: "Open dataset" }));
    expect(window.location.search).toBe("?draft=d1&dataset=customers&tab=measures");
    await waitFor(() => expect(expanded("customers")).toBe("true"));
  }, 15000);
});
